import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

const LIMIT = 1024 * 1024;

// Bound the actual read even if the input changes after its initial stat.
export async function readEvidence(path) {
  const info = await lstat(path);
  if (!info.isFile() || !info.size || info.size > LIMIT) throw Error();
  const file = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = await file.stat();
    if (
      !current.isFile() ||
      current.ino !== info.ino ||
      current.dev !== info.dev ||
      current.size !== info.size
    )
      throw Error();
    const data = Buffer.alloc(current.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== current.size) throw Error();
    return {
      bytes: data.subarray(0, offset),
      data: JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          data.subarray(0, offset),
        ),
      ),
    };
  } finally {
    await file.close();
  }
}
