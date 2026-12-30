import { compressTile } from './tileCodec';
import type { CompressionReply, CompressionRequest } from './tileCompressor';

/** Compresses the tiles of one request at a time; see `createTileCompressor`. */
addEventListener('message', async ({ data: { id, tiles } }: MessageEvent<CompressionRequest>) => {
  const stored = await Promise.all(tiles.map(compressTile));
  const reply: CompressionReply = { id, stored };
  (self as unknown as Worker).postMessage(reply, [...new Set(stored.map(({ buffer }) => buffer))]);
});
