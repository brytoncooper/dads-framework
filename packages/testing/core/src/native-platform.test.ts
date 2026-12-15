import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectNativeLibcWith, nativePackageNameForPlatform, resolveNativeTestingBinary } from "./native-platform.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("Dads Testing native package selection", () => {
  it("maps every supported platform tuple to one optional package", () => {
    expect(nativePackageNameForPlatform("darwin", "arm64")).toBe("@dads-framework/testing-native-darwin-arm64");
    expect(nativePackageNameForPlatform("darwin", "x64")).toBe("@dads-framework/testing-native-darwin-x64");
    expect(nativePackageNameForPlatform("linux", "arm64", "glibc")).toBe(
      "@dads-framework/testing-native-linux-arm64-gnu",
    );
    expect(nativePackageNameForPlatform("linux", "arm64", "musl")).toBe(
      "@dads-framework/testing-native-linux-arm64-musl",
    );
    expect(nativePackageNameForPlatform("linux", "x64", "glibc")).toBe("@dads-framework/testing-native-linux-x64-gnu");
    expect(nativePackageNameForPlatform("linux", "x64", "musl")).toBe("@dads-framework/testing-native-linux-x64-musl");
    expect(nativePackageNameForPlatform("win32", "x64")).toBe("@dads-framework/testing-native-win32-x64");
  });

  it("refuses Linux with an undetected libc rather than guessing a runtime", () => {
    expect(() => nativePackageNameForPlatform("linux", "x64", "unknown")).toThrow(
      "Dads Testing does not provide a native package for Linux x64 with libc unknown; the supported Linux runtimes are glibc and musl.",
    );
    expect(() =>
      resolveNativeTestingBinary({
        environment: {},
        platform: "linux",
        architecture: "arm64",
        libc: "unknown",
        packageResolver: () => {
          throw new Error("no package lookup should run");
        },
      }),
    ).toThrow("the supported Linux runtimes are glibc and musl");
  });

  it("names the musl tuples among supported targets for an unsupported Linux architecture", () => {
    expect(() => nativePackageNameForPlatform("linux", "riscv64", "musl")).toThrow(
      "Supported targets are darwin/arm64, darwin/x64, linux/arm64/glibc, linux/arm64/musl, linux/x64/glibc, linux/x64/musl, and win32/x64.",
    );
  });

  it("resolves the musl package on a musl host", () => {
    const binary = developmentBinary("dad-test-musl");
    const requested: string[] = [];

    expect(
      resolveNativeTestingBinary({
        environment: {},
        platform: "linux",
        architecture: "x64",
        libc: "musl",
        packageResolver: (packageName) => {
          requested.push(packageName);
          return binary;
        },
      }),
    ).toEqual({ binary, source: "platform-package" });
    expect(requested).toEqual(["@dads-framework/testing-native-linux-x64-musl"]);
  });

  it("reports a missing optional package precisely", () => {
    expect(() =>
      resolveNativeTestingBinary({
        platform: "darwin",
        architecture: "arm64",
        packageResolver: () => {
          throw new Error("module not found");
        },
      }),
    ).toThrow("@dads-framework/testing-native-darwin-arm64 is not installed");
  });

  it("accepts an existing development binary without spawning it", () => {
    const binary = developmentBinary("dad-test");

    expect(resolveNativeTestingBinary({ explicitBinary: binary })).toEqual({
      binary,
      source: "nativeBinary",
    });
  });
});

/**
 * The variable replaces the platform package rather than backing it up: it is
 * read before any package lookup, so a platform with no package installed
 * still resolves, and an explicit option is read before the variable.
 */
describe("Dads Testing development binary precedence", () => {
  const refuseEveryPackage = (): string => {
    throw new Error("module not found");
  };

  it("uses DADS_TEST_NATIVE_BINARY in place of a missing platform package", () => {
    const binary = developmentBinary("dad-test-from-environment");

    expect(
      resolveNativeTestingBinary({
        environment: { DADS_TEST_NATIVE_BINARY: binary },
        platform: "darwin",
        architecture: "arm64",
        packageResolver: refuseEveryPackage,
      }),
    ).toEqual({ binary, source: "DADS_TEST_NATIVE_BINARY" });
  });

  it("reads an explicit nativeBinary before the variable", () => {
    const explicitBinary = developmentBinary("dad-test-explicit");
    const environmentBinary = developmentBinary("dad-test-environment");

    expect(
      resolveNativeTestingBinary({
        explicitBinary,
        environment: { DADS_TEST_NATIVE_BINARY: environmentBinary },
        packageResolver: refuseEveryPackage,
      }),
    ).toEqual({ binary: explicitBinary, source: "nativeBinary" });
  });

  it("names the source that supplied a path with no file behind it", () => {
    const absent = join(temporaryDirectory(), "absent");

    expect(() =>
      resolveNativeTestingBinary({
        environment: { DADS_TEST_NATIVE_BINARY: absent },
        packageResolver: refuseEveryPackage,
      }),
    ).toThrow(`The DADS_TEST_NATIVE_BINARY path does not exist: ${absent}.`);
    expect(() => resolveNativeTestingBinary({ explicitBinary: absent })).toThrow(
      `The nativeBinary path does not exist: ${absent}.`,
    );
  });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "dads-testing-native-platform-"));
  temporaryDirectories.push(directory);
  return directory;
}

function developmentBinary(name: string): string {
  const binary = join(temporaryDirectory(), name);
  writeFileSync(binary, "development fixture");
  return binary;
}

describe("Dads Testing Linux libc detection", () => {
  const noLoader = (): readonly string[] => ["libc.so.6", "ld-linux-x86-64.so.2"];
  const refuseRead = (): never => {
    throw new Error("unavailable");
  };

  it("does not inspect libc outside Linux", () => {
    expect(detectNativeLibcWith("darwin", { readReport: refuseRead, listDirectory: refuseRead })).toBe(
      "not-applicable",
    );
  });

  it("reads glibc from the diagnostic report header", () => {
    expect(
      detectNativeLibcWith("linux", {
        readReport: () => ({ header: { glibcVersionRuntime: "2.35" }, sharedObjects: [] }),
        listDirectory: noLoader,
      }),
    ).toBe("glibc");
  });

  it("keeps a glibc report authoritative over a musl loader installed on disk", () => {
    expect(
      detectNativeLibcWith("linux", {
        readReport: () => ({ header: { glibcVersionRuntime: "2.35" }, sharedObjects: [] }),
        listDirectory: () => ["ld-musl-x86_64.so.1"],
      }),
    ).toBe("glibc");
  });

  it("reads musl from the loader among the report's shared objects", () => {
    expect(
      detectNativeLibcWith("linux", {
        readReport: () => ({ header: {}, sharedObjects: ["/usr/local/bin/node", "/lib/ld-musl-aarch64.so.1"] }),
        listDirectory: noLoader,
      }),
    ).toBe("musl");
  });

  it("reads musl from Alpine's libc.musl alias among the report's shared objects", () => {
    expect(
      detectNativeLibcWith("linux", {
        readReport: () => ({ header: {}, sharedObjects: ["/lib/libc.musl-x86_64.so.1"] }),
        listDirectory: noLoader,
      }),
    ).toBe("musl");
  });

  it("falls back to the musl loader on disk when the report is unavailable", () => {
    expect(
      detectNativeLibcWith("linux", { readReport: refuseRead, listDirectory: () => ["ld-musl-x86_64.so.1"] }),
    ).toBe("musl");
  });

  it("does not take a similarly named file for the musl loader", () => {
    expect(
      detectNativeLibcWith("linux", {
        readReport: () => ({ header: {}, sharedObjects: ["/opt/not-ld-musl-x86_64.so.1"] }),
        listDirectory: () => ["ld-musl-x86_64.so.1.bak", "musl"],
      }),
    ).toBe("unknown");
  });

  it("reports unknown when neither the report nor the filesystem identifies a libc", () => {
    expect(detectNativeLibcWith("linux", { readReport: refuseRead, listDirectory: refuseRead })).toBe("unknown");
    expect(detectNativeLibcWith("linux", { readReport: () => null, listDirectory: noLoader })).toBe("unknown");
    expect(
      detectNativeLibcWith("linux", {
        readReport: () => ({ header: [], sharedObjects: "ld-musl" }),
        listDirectory: noLoader,
      }),
    ).toBe("unknown");
  });
});
