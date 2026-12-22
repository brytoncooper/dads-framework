import type { Dirent, Stats } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import { METADATA_SUFFIX, OBJECT_METADATA_FOLDER, OBJECTS_FOLDER, SIDECAR_SUFFIX, TEMP_MARKER } from "./disk-files.js";

/** The file-system calls the sweep makes; Node's own on a box, a failing fake in tests. */
export type SweepFileSystem = {
  readonly readdir: (folder: string) => Promise<Dirent[]>;
  readonly stat: (path: string) => Promise<Stats>;
  readonly rm: (path: string) => Promise<void>;
};

export const NODE_SWEEP_FILE_SYSTEM: SweepFileSystem = {
  readdir: (folder) => readdir(folder, { withFileTypes: true }),
  stat: (path) => stat(path),
  rm: (path) => rm(path, { force: true }),
};

/**
 * What one sweep did. `removed` counts temp files and `orphansRemoved` metadata
 * files without their object; `failedSample` is one path (relative to the root)
 * it could not list, check or remove.
 */
export type StaleTempFileSweep = {
  readonly removed: number;
  readonly orphansRemoved: number;
  readonly failed: number;
  readonly failedSample: string | null;
};

/**
 * Removes every `*.tmp-*` file under `root` last written before `before`:
 * what a crash or power cut left between a temp write and its rename. A
 * younger one may belong to a write still running, so it stays. Also removes,
 * once as old, a sidecar under `objects/` or a metadata file under
 * `object-metadata/` whose object is not there.
 *
 * Best effort, and never throws: a folder it cannot list or a file it cannot
 * stat or remove is counted in `failed` and skipped, and every other stale
 * file is still removed. A file or folder gone meanwhile is not a failure.
 */
export async function removeStaleTempFiles(
  root: string,
  before: number,
  fileSystem: SweepFileSystem = NODE_SWEEP_FILE_SYSTEM,
): Promise<StaleTempFileSweep> {
  const sweep = new Sweep(root, before, fileSystem);
  await sweep.run();
  return sweep.result();
}

class Sweep {
  private removed = 0;
  private orphansRemoved = 0;
  private failed = 0;
  private failedSample: string | null = null;
  private readonly folders: string[];

  constructor(
    private readonly root: string,
    private readonly before: number,
    private readonly fileSystem: SweepFileSystem,
  ) {
    this.folders = [root];
  }

  async run(): Promise<void> {
    let folder = this.folders.pop();
    while (folder !== undefined) {
      await this.sweepFolder(folder);
      folder = this.folders.pop();
    }
  }

  result(): StaleTempFileSweep {
    return {
      removed: this.removed,
      orphansRemoved: this.orphansRemoved,
      failed: this.failed,
      failedSample: this.failedSample,
    };
  }

  private async sweepFolder(folder: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await this.fileSystem.readdir(folder);
    } catch (error) {
      this.failUnlessGone(folder, error);
      return;
    }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) this.folders.push(path);
      else if (entry.isFile() && entry.name.includes(TEMP_MARKER)) await this.removeTempIfStale(path);
      else if (entry.isFile()) await this.removeIfOrphaned(path);
    }
  }

  private async removeTempIfStale(path: string): Promise<void> {
    try {
      if (await this.removeIfStale(path)) this.removed += 1;
    } catch (error) {
      this.failUnlessGone(path, error);
    }
  }

  private async removeIfOrphaned(path: string): Promise<void> {
    const object = this.objectDescribedBy(path);
    if (object === null) return;
    try {
      // The object first, then the age: a file rewritten meanwhile reads as young and stays.
      if (await this.isFile(object)) return;
      if (await this.removeIfStale(path)) this.orphansRemoved += 1;
    } catch (error) {
      this.failUnlessGone(path, error);
    }
  }

  private async removeIfStale(path: string): Promise<boolean> {
    const written = await this.fileSystem.stat(path);
    if (written.mtimeMs >= this.before) return false;
    await this.fileSystem.rm(path);
    return true;
  }

  /** The object a sidecar or metadata file belongs to; null for every other file. */
  private objectDescribedBy(path: string): string | null {
    const [folder, ...rest] = relative(this.root, path).split(sep);
    if (folder === OBJECTS_FOLDER && path.endsWith(SIDECAR_SUFFIX)) {
      return path.slice(0, -SIDECAR_SUFFIX.length);
    }
    if (folder === OBJECT_METADATA_FOLDER && path.endsWith(METADATA_SUFFIX)) {
      return join(this.root, OBJECTS_FOLDER, ...rest).slice(0, -METADATA_SUFFIX.length);
    }
    return null;
  }

  private async isFile(path: string): Promise<boolean> {
    try {
      return (await this.fileSystem.stat(path)).isFile();
    } catch (error) {
      if (isMissingPath(error)) return false;
      throw error;
    }
  }

  private failUnlessGone(path: string, error: unknown): void {
    if (isMissingPath(error)) return;
    this.failed += 1;
    this.failedSample ??= relative(this.root, path) || ".";
  }
}

/** Gone, or under a path that is now a file. */
function isMissingPath(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}
