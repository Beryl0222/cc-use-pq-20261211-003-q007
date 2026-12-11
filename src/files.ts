import {constants} from "node:fs";
import {open,realpath} from "node:fs/promises";
import {isAbsolute,relative,resolve} from "node:path";
const maxInput=8*1024*1024;
export async function restricted(directory: string, location: string) {
  if (isAbsolute(location)) {
    throw new Error("stream path must be relative");
  }
  const absolute = await realpath(resolve(directory, location));
  const back = relative(directory, absolute);
  if (!back || back === ".." || back.startsWith("../") || isAbsolute(back)) {
    throw new Error("stream outside the inventory directory");
  }
  return absolute;
}

export async function readJson(location: string) {
  const file = await open(location, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxInput) {
      throw new Error("JSON input is not a bounded regular file");
    }
    const raw = await file.readFile();
    if (raw.length !== stat.size) {
      throw new Error("JSON input changed during read");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as unknown;
  } finally {
    await file.close();
  }
}

