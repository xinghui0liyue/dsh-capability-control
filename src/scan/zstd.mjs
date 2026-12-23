// 逐帧解压 DSH 会话日志（v4：首帧一行 header，其余帧每行一个事件 JSON）。
// 尾部不完整的帧直接忽略（会话还在写）。
import fs from 'node:fs'
import zlib from 'node:zlib'

const ZSTD_MAGIC = 0xFD2FB528

export function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error('会话日志结构损坏：字节 ' + offset + ' 处不是 zstd 帧魔数')
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) throw new Error('会话日志结构损坏：zstd 帧头保留位被置位')
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) throw new Error('会话日志结构损坏：zstd 块类型保留值')
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return { frames }
}

export function iterateLogEvents(logPath, onEvent) {
  if (typeof zlib.zstdDecompressSync !== 'function') throw new Error('当前 Node 不支持 zstd（需要带内置 zstd 的 Node 24 运行时）')
  const buf = fs.readFileSync(logPath)
  const scan = scanZstdFrames(buf)
  for (const f of scan.frames) {
    let text
    try { text = zlib.zstdDecompressSync(buf.subarray(f.start, f.end)).toString('utf8') } catch { continue }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line) continue
      let e
      try { e = JSON.parse(line) } catch { continue }
      if (!e || typeof e !== 'object' || e.type === 'session') continue
      onEvent(e)
    }
  }
  return { frames: scan.frames.length }
}
