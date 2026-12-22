/**
 * What: a disk multipart completion that does not land leaves no metadata, no
 * sidecar and no temp file behind, and an object already at the key keeps its
 * bytes and metadata.
 * Why: on a full disk, every failed completion would otherwise leave files
 * that use the space and describe an object that is not there.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DiskDirectTransferStorage } from "./disk-direct-transfer-storage.js";
import type { MultipartUploadRef, UploadedPart } from "./direct-transfer-storage.js";
import { DiskObjectStorage, type DiskObjectStorageOptions, SiteDiskLow } from "./disk-object-storage.js";

const KEY = "uploads/report";
const GIB = 1024 ** 3;

let root: string;
/** Free-space answers still to give before the disk reads as full. */
let answersBeforeFull: number;

function options(minFreeBytes?: number): DiskObjectStorageOptions {
  return {
    rootDirectory: root,
    signingKey: () => Promise.resolve(new Uint8Array(32).fill(5)),
    publicPathPrefix: "/files",
    clock: () => new Date("2026-11-12T12:00:00.000Z"),
    freeSpace: () => {
      const freeBytes = answersBeforeFull > 0 ? 500 * GIB : 0;
      answersBeforeFull -= 1;
      return Promise.resolve({ freeBytes, totalBytes: 1000 * GIB });
    },
    ...(minFreeBytes === undefined ? {} : { minFreeBytes }),
    log: { warn: () => undefined },
  };
}

type Ready = MultipartUploadRef & { readonly parts: readonly UploadedPart[] };

async function uploadOf(transfers: DiskDirectTransferStorage, text: string, version: string = text): Promise<Ready> {
  const upload = await transfers.startMultipartUpload({
    key: KEY,
    contentType: "text/plain",
    metadata: { version },
  });
  const url = await transfers.presignUploadPart({ ...upload, partNumber: 1, expiresInSeconds: 300 });
  const query = new URL(url, "http://site.local").searchParams;
  await transfers.receivePart(
    {
      key: query.get("key") ?? "",
      upload: query.get("upload") ?? "",
      part: query.get("part") ?? "",
      expires: query.get("expires") ?? "",
      sig: query.get("sig") ?? "",
    },
    new TextEncoder().encode(text),
  );
  return { ...upload, parts: (await transfers.listUploadedParts(upload)) ?? [] };
}

/** Every file the driver keeps for objects, leaving open uploads out. */
async function objectFiles(): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .filter((path) => !path.startsWith("multipart"))
    .sort();
}

const STORED_FILES = [
  "object-metadata/uploads/report.json",
  "objects/uploads/report",
  "objects/uploads/report.meta.json",
];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "disk-rollback-"));
  answersBeforeFull = Infinity;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe("DiskDirectTransferStorage completion that does not land", () => {
  it.each([
    ["before the metadata is written", 0],
    ["after the metadata is written", 1],
  ])("writes nothing when the disk is full %s, and can be retried", async (_when, answers) => {
    const transfers = new DiskDirectTransferStorage(new DiskObjectStorage(options()));
    const upload = await uploadOf(transfers, "first");
    answersBeforeFull = answers;

    await expect(transfers.completeMultipartUpload(upload)).rejects.toBeInstanceOf(SiteDiskLow);
    await expect(objectFiles()).resolves.toEqual([]);

    answersBeforeFull = Infinity;
    await transfers.completeMultipartUpload(upload);
    await expect(objectFiles()).resolves.toEqual(STORED_FILES);
  });

  it("removes the metadata and sidecar when the final rename fails", async () => {
    const transfers = new DiskDirectTransferStorage(new DiskObjectStorage(options()));
    const upload = await uploadOf(transfers, "first");
    // A folder where the object belongs: the body cannot be renamed onto it.
    await mkdir(join(root, "objects", KEY), { recursive: true });
    await writeFile(join(root, "objects", KEY, "child"), "x");

    await expect(transfers.completeMultipartUpload(upload)).rejects.toThrow();

    await expect(objectFiles()).resolves.toEqual(["objects/uploads/report/child"]);
  });

  it("keeps the object already at the key and its metadata", async () => {
    const transfers = new DiskDirectTransferStorage(new DiskObjectStorage(options()));
    await transfers.completeMultipartUpload(await uploadOf(transfers, "first"));
    const second = await uploadOf(transfers, "second");
    answersBeforeFull = 1;

    await expect(transfers.completeMultipartUpload(second)).rejects.toBeInstanceOf(SiteDiskLow);

    await expect(transfers.headObject(KEY)).resolves.toMatchObject({ byteSize: 5, metadata: { version: "first" } });
    await expect(objectFiles()).resolves.toEqual(STORED_FILES);
  });

  it("restores previous metadata when an identical-body overwrite fails before the object lands", async () => {
    const transfers = new DiskDirectTransferStorage(new DiskObjectStorage(options()));
    await transfers.completeMultipartUpload(await uploadOf(transfers, "same-body", "v1"));
    const overwrite = await uploadOf(transfers, "same-body", "v2");
    answersBeforeFull = 1;

    await expect(transfers.completeMultipartUpload(overwrite)).rejects.toBeInstanceOf(SiteDiskLow);

    await expect(transfers.headObject(KEY)).resolves.toMatchObject({ byteSize: 9, metadata: { version: "v1" } });
    await expect(objectFiles()).resolves.toEqual(STORED_FILES);
  });

  it("keeps the new metadata when an identical-body overwrite landed before a post-rename failure", async () => {
    const objects = new DiskObjectStorage(options());
    const transfers = new DiskDirectTransferStorage(objects);
    await transfers.completeMultipartUpload(await uploadOf(transfers, "same-body", "v1"));
    const overwrite = await uploadOf(transfers, "same-body", "v2");
    const put = objects.put.bind(objects);
    vi.spyOn(objects, "put").mockImplementationOnce(async (...written) => {
      await put(...written);
      throw new Error("folder sync failed");
    });

    await expect(transfers.completeMultipartUpload(overwrite)).rejects.toThrow("folder sync failed");

    await expect(transfers.headObject(KEY)).resolves.toMatchObject({ byteSize: 9, metadata: { version: "v2" } });
  });

  it("keeps the new metadata when the object landed before the failure", async () => {
    const objects = new DiskObjectStorage(options());
    const transfers = new DiskDirectTransferStorage(objects);
    const upload = await uploadOf(transfers, "first");
    const put = objects.put.bind(objects);
    vi.spyOn(objects, "put").mockImplementation(async (...written) => {
      await put(...written);
      throw new Error("folder sync failed");
    });

    await expect(transfers.completeMultipartUpload(upload)).rejects.toThrow("folder sync failed");

    await expect(transfers.headObject(KEY)).resolves.toMatchObject({ metadata: { version: "first" } });
  });

  it("does not let one completion's rollback undo the next one's metadata", async () => {
    const objects = new DiskObjectStorage(options());
    const transfers = new DiskDirectTransferStorage(objects);
    const failing = await uploadOf(transfers, "failing");
    const landing = await uploadOf(transfers, "landing");
    vi.spyOn(objects, "put").mockImplementationOnce(() => Promise.reject(new Error("write failed")));

    const outcomes = await Promise.allSettled([
      transfers.completeMultipartUpload(failing),
      transfers.completeMultipartUpload(landing),
    ]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
    const head = await transfers.headObject(KEY);
    const stored = new TextDecoder().decode((await objects.get(KEY))?.body);
    expect(head?.metadata).toEqual({ version: stored });
  });

  it("takes minFreeBytes as the floor in place of the default", async () => {
    // The fake volume has 500 GiB free: four more bytes fit, five do not.
    const objects = new DiskObjectStorage(options(500 * GIB - 4));

    await objects.put(KEY, "four", "text/plain");

    await expect(objects.put(KEY, "fives", "text/plain")).rejects.toBeInstanceOf(SiteDiskLow);
  });

  it.each([-1, 1.5, Number.NaN])("refuses %s as minFreeBytes", (minFreeBytes) => {
    expect(() => new DiskObjectStorage(options(minFreeBytes))).toThrow(RangeError);
  });
});
