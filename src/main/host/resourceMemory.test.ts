import { readFile } from "node:fs/promises";
import { memoryUsedBytes } from "@core/placed/memoryUsed";
import * as platform from "@core/platform";
import { validResourceMemory } from "@shared/resources";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  heldFromCgroup,
  linuxFiguresFromMeminfo,
  macPagesFromVmStat,
  macPressureFromSysctl,
  memoryPressureStandIn,
  readResourceMemory,
  runningDistributionName,
  type WslExec,
  withMacMemoryFacts,
  withMemoryLimit,
  wslMachineBelowInstalled,
  wslMachineFrom,
  wslText,
} from "./resourceMemory";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  readFile: vi.fn(),
}));

/**
 * INF-213: the 4:10:05 PM vm_stat of this MacBook, page size 16 KiB as vm_stat
 * prints it. The saved sample omitted that header line; the parser reads it.
 */
const MACBOOK_VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    15979.
Pages active:                                 566399.
Pages inactive:                               553134.
Pages speculative:                             13408.
Pages wired down:                             223532.
Pages purgeable:                               18976.
File-backed pages:                            265899.
`;

const electron = {
  totalBytes: 24 * 1024 ** 3,
  freeBytes: 15_979 * 16_384,
  purgeableBytes: 18_976 * 16_384,
  fileBackedBytes: 265_899 * 16_384,
};

describe("macOS memory facts from the real 4:10:05 PM reading", () => {
  it("reads inactive and speculative pages, and keeps Electron's facts when the system read fails", () => {
    expect(macPagesFromVmStat(MACBOOK_VM_STAT)).toEqual({
      inactiveBytes: 553_134 * 16_384,
      speculativeBytes: 13_408 * 16_384,
    });
    expect(macPressureFromSysctl("1\n")).toBe("normal");
    expect(macPressureFromSysctl("2")).toBe("warning");
    expect(macPressureFromSysctl("4")).toBe("critical");
    expect(macPressureFromSysctl("8")).toBe("critical");
    expect(withMacMemoryFacts(electron, null)).toEqual(electron);
    expect(
      withMacMemoryFacts(electron, {
        inactiveBytes: 553_134 * 16_384,
        speculativeBytes: 13_408 * 16_384,
        memoryPressure: "normal",
      }).inactiveBytes,
    ).toBe(553_134 * 16_384);
  });
});

// Intent: INF-2108. A journey on a loaded Mac reads the level its launch
// stands in, never that Mac's own, which woke its first mate mid-test.
describe("a stood-in memory pressure level", () => {
  it("replaces macOS's level in a development run, and never in a packaged build", () => {
    const env = { INFINITARY_MEMORY_PRESSURE: "normal" };
    expect(memoryPressureStandIn(env, false)).toBe("normal");
    expect(memoryPressureStandIn({ INFINITARY_MEMORY_PRESSURE: " warning\n" }, false)).toBe(
      "warning",
    );
    expect(memoryPressureStandIn(env, true)).toBeUndefined();
    expect(memoryPressureStandIn({}, false)).toBeUndefined();
    expect(memoryPressureStandIn({ INFINITARY_MEMORY_PRESSURE: "2" }, false)).toBeUndefined();
  });
});

/**
 * Outside request #698: on a Windows home, the WSL 2 machine's Linux figures.
 * The /proc/meminfo is the hosted Windows lab's fresh Alpine machine, read
 * with `wsl.exe -d lab -u root -e cat /proc/meminfo`.
 */
const ALPINE_MEMINFO = `MemTotal:        8131120 kB
MemFree:         7629684 kB
MemAvailable:    7730372 kB
Buffers:           37356 kB
Cached:           203584 kB
SwapCached:            0 kB
Active:            47952 kB
Inactive:         201396 kB
Active(anon):       2908 kB
Inactive(anon):     9036 kB
Active(file):      45044 kB
Inactive(file):   192360 kB
Unevictable:           0 kB
Mlocked:               0 kB
SwapTotal:       2097152 kB
SwapFree:        2097152 kB
Dirty:                 0 kB
Writeback:             0 kB
AnonPages:          8568 kB
Mapped:            15720 kB
Shmem:              3444 kB
KReclaimable:       7192 kB
Slab:              34264 kB
SReclaimable:       7192 kB
SUnreclaim:        27072 kB
KernelStack:        1872 kB
PageTables:         1468 kB
SecPageTables:         0 kB
NFS_Unstable:          0 kB
Bounce:                0 kB
WritebackTmp:          0 kB
CommitLimit:     6162712 kB
Committed_AS:      18880 kB
VmallocTotal:   34359738367 kB
VmallocUsed:       26932 kB
VmallocChunk:          0 kB
Percpu:             1072 kB
HardwareCorrupted:     0 kB
AnonHugePages:         0 kB
ShmemHugePages:        0 kB
ShmemPmdMapped:        0 kB
FileHugePages:         0 kB
FilePmdMapped:         0 kB
Balloon:               0 kB
HugePages_Total:       0
HugePages_Free:        0
HugePages_Rsvd:        0
HugePages_Surp:        0
Hugepagesize:       2048 kB
Hugetlb:               0 kB
DirectMap4k:       29696 kB
DirectMap2M:     4159488 kB
DirectMap1G:    13631488 kB
`;
const INSTALLED_WINDOWS = 17_174_302_720;

describe("the WSL 2 machine's Linux figures (#698)", () => {
  it("reads MemTotal and MemAvailable in bytes", () => {
    expect(linuxFiguresFromMeminfo(ALPINE_MEMINFO)).toEqual({
      totalBytes: 8_131_120 * 1024,
      availableBytes: 7_730_372 * 1024,
    });
  });

  it("has no figures when either line is missing", () => {
    expect(
      linuxFiguresFromMeminfo("MemTotal:        8131120 kB\nMemFree:         7629684 kB\n"),
    ).toBeNull();
  });

  it("names the first running distribution, in UTF-8 or the UTF-16 wsl.exe writes without WSL_UTF8", () => {
    // The hosted Windows lab's raw `wsl.exe --list --running --quiet` answers, with and without WSL_UTF8.
    expect(runningDistributionName(wslText(Buffer.from("6c61620d0a", "hex")))).toBe("lab");
    expect(runningDistributionName(wslText(Buffer.from("6c00610062000d000a00", "hex")))).toBe(
      "lab",
    );
    expect(runningDistributionName(wslText(Buffer.from("", "hex")))).toBeNull();
  });

  it("passes on no name that would read as a flag", () => {
    expect(runningDistributionName("--exec\r\n")).toBeNull();
  });
});

describe("the gated read inside the WSL 2 machine (#698)", () => {
  function recorder(answers: Record<string, string | null>) {
    const calls: string[][] = [];
    const exec: WslExec = async (args) => {
      calls.push([...args]);
      return answers[args[0] ?? ""] ?? null;
    };
    return { calls, exec };
  }
  const running = { "--list": "lab\r\n", "--distribution": ALPINE_MEMINFO };

  it("reads the first running distribution's memory while the line holds a run", async () => {
    const { calls, exec } = recorder(running);
    const machine = await wslMachineFrom({
      residentBytes: 8_114_165_350,
      lineHoldsRun: true,
      exec,
    });
    expect(calls).toEqual([
      ["--list", "--running", "--quiet"],
      ["--distribution", "lab", "--exec", "cat", "/proc/meminfo"],
    ]);
    expect(machine).toEqual({
      residentBytes: 8_114_165_350,
      totalBytes: 8_131_120 * 1024,
      availableBytes: 7_730_372 * 1024,
    });
  });

  it("runs no wsl.exe while the line holds nothing, so an idle machine can stop", async () => {
    const { calls, exec } = recorder(running);
    expect(
      await wslMachineFrom({ residentBytes: 8_114_165_350, lineHoldsRun: false, exec }),
    ).toEqual({
      residentBytes: 8_114_165_350,
    });
    expect(calls).toEqual([]);
  });

  it("runs no wsl.exe when the table lists no single vmmemWSL", async () => {
    const { calls, exec } = recorder(running);
    expect(
      await wslMachineFrom({ residentBytes: undefined, lineHoldsRun: true, exec }),
    ).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("starts no distribution when none is running", async () => {
    const { calls, exec } = recorder({ "--list": "" });
    expect(
      await wslMachineFrom({ residentBytes: 8_114_165_350, lineHoldsRun: true, exec }),
    ).toEqual({
      residentBytes: 8_114_165_350,
    });
    expect(calls).toEqual([["--list", "--running", "--quiet"]]);
  });

  it("keeps the working set and leaves Linux's figures out when the read fails", async () => {
    const { exec } = recorder({ "--list": "lab\r\n", "--distribution": null });
    expect(
      await wslMachineFrom({ residentBytes: 8_114_165_350, lineHoldsRun: true, exec }),
    ).toEqual({
      residentBytes: 8_114_165_350,
    });
  });

  it("drops Linux figures that are not below installed memory, as a WSL 1 distribution reads Windows' own", () => {
    const wsl1 = {
      residentBytes: 8_114_165_350,
      totalBytes: INSTALLED_WINDOWS,
      availableBytes: 7_730_372 * 1024,
    };
    expect(wslMachineBelowInstalled(wsl1, INSTALLED_WINDOWS)).toEqual({
      residentBytes: 8_114_165_350,
    });
    const wsl2 = { ...wsl1, totalBytes: 8_131_120 * 1024 };
    expect(wslMachineBelowInstalled(wsl2, INSTALLED_WINDOWS)).toEqual(wsl2);
  });
});

/** Outside request #698's third rule, a bounded check over every case below on the real gated read. */
const GIB = 1024 ** 3;
describe("rule 3: the app starts no wsl.exe while its line holds no run, and never starts a distribution", () => {
  it("calls wsl.exe only while the line holds a run and one vmmemWSL runs, and reads only a listed distribution", async () => {
    const lists = ["", "lab\r\n", "Ubuntu\r\nlab\r\n", "--exec\r\n"];
    for (const lineHoldsRun of [false, true])
      for (const residentBytes of [undefined, 8 * GIB])
        for (const listed of lists)
          for (const meminfo of [null, "MemTotal: 8131120 kB\nMemAvailable: 7730372 kB\n"]) {
            const calls: string[][] = [];
            const exec: WslExec = async (args) => {
              calls.push([...args]);
              return args[0] === "--list" ? listed : meminfo;
            };
            await wslMachineFrom({ residentBytes, lineHoldsRun, exec });
            if (!lineHoldsRun || residentBytes === undefined) {
              expect(calls).toEqual([]);
              continue;
            }
            expect(calls[0]).toEqual(["--list", "--running", "--quiet"]);
            const names = listed.split(/\r?\n/).filter(Boolean);
            for (const call of calls.slice(1)) {
              expect(call[0]).toBe("--distribution");
              expect(names).toContain(call[1]);
              expect(call[1]?.startsWith("-")).toBe(false);
            }
            expect(calls.length).toBeLessThanOrEqual(2);
          }
  });
});

describe("a memory limit on the app (#16)", () => {
  const GIB = 1024 ** 3;
  /** A 60 GB Linux computer with 44 GiB available. */
  const computer = { totalBytes: 60 * GIB, freeBytes: 20 * GIB, availableBytes: 44 * GIB };

  it("counts all a group holds but its file cache and reclaimable slab", () => {
    // Figures of a running app's group on Linux 7.0, shared memory inside `file`.
    const stat = `anon 661172224
file 517935104
kernel 96894976
shmem 23724032
inactive_anon 23724032
inactive_file 489734144
active_file 4493312
slab_reclaimable 79356936
slab_unreclaimable 7115800
`;
    expect(heldFromCgroup("1281470464\n", stat)).toBe(
      1_281_470_464 - 489_734_144 - 4_493_312 - 79_356_936,
    );
    // With no cache figures, all of it counts as held.
    expect(heldFromCgroup("1281470464\n", "anon 1\n")).toBe(1_281_470_464);
    expect(heldFromCgroup("max\n", stat)).toBeUndefined();
  });

  it("gives the lower total, and the lower of the computer's room and the limit's", () => {
    const within = withMemoryLimit(computer, 24 * GIB, 22 * GIB);
    expect(within).toMatchObject({
      totalBytes: 24 * GIB,
      freeBytes: 2 * GIB,
      availableBytes: 2 * GIB,
      limited: true,
    });
    expect(validResourceMemory(within)).toBe(true);
    // The computer runs out first: another program outside the app holds the rest.
    expect(
      withMemoryLimit({ ...computer, availableBytes: 3 * GIB }, 24 * GIB, 4 * GIB).availableBytes,
    ).toBe(3 * GIB);
    // Past the limit, as `memory.high` allows for a while, leaves nothing rather than less.
    expect(withMemoryLimit(computer, 24 * GIB, 25 * GIB).availableBytes).toBe(0);
  });

  it("keeps the computer's own figures with no limit below them", () => {
    expect(withMemoryLimit(computer, computer.totalBytes, 5 * GIB)).toBe(computer);
  });

  describe("read from Linux", () => {
    const systemMemoryInfo = Object.getOwnPropertyDescriptor(process, "getSystemMemoryInfo");
    afterEach(() => {
      vi.restoreAllMocks();
      if (systemMemoryInfo) Object.defineProperty(process, "getSystemMemoryInfo", systemMemoryInfo);
      else Reflect.deleteProperty(process, "getSystemMemoryInfo");
    });

    /** Linux's own files, on an 8 GiB computer that has 6 available. */
    const linux = (files: Record<string, string>) => {
      vi.spyOn(platform, "hostPlatform").mockReturnValue("linux");
      vi.mocked(readFile).mockImplementation(async (path) => {
        const text = files[String(path)];
        if (text === undefined) throw new Error(`ENOENT: ${path}`);
        return text;
      });
      process.getSystemMemoryInfo = () =>
        ({ total: 8 * 1024 ** 2, free: 1024 ** 2, available: 6 * 1024 ** 2 }) as never;
    };
    const group = "/sys/fs/cgroup/user.slice/app-infinitary-42.scope";
    const files = {
      "/proc/meminfo": "SwapTotal: 8 kB\nSwapFree: 6 kB\n",
      "/proc/self/cgroup": "0::/user.slice/app-infinitary-42.scope\n",
      [`${group}/memory.high`]: `${GIB}\n`,
      [`${group}/memory.max`]: `${2 * GIB}\n`,
      [`${group}/memory.current`]: `${700 * 1024 ** 2}\n`,
      [`${group}/memory.stat`]: `inactive_file ${100 * 1024 ** 2}\nactive_file ${60 * 1024 ** 2}\nslab_reclaimable ${40 * 1024 ** 2}\n`,
    };

    it("reads what the app's own control group holds against its limit", async () => {
      linux(files);
      expect(await readResourceMemory()).toEqual({
        totalBytes: GIB,
        limited: true,
        // 1024 MiB less the 500 MiB of the 700 held that Linux cannot give back.
        freeBytes: 524 * 1024 ** 2,
        availableBytes: 524 * 1024 ** 2,
        swapUsedBytes: 2048,
      });
    });

    it("takes the hard limit where the group has no lower one", async () => {
      linux({ ...files, [`${group}/memory.high`]: "max\n" });
      expect(await readResourceMemory()).toMatchObject({
        totalBytes: 2 * GIB,
        availableBytes: 1548 * 1024 ** 2,
      });
    });

    const wholeComputer = { totalBytes: 8 * GIB, freeBytes: GIB, availableBytes: 6 * GIB };

    // Node's own figure is also lowered by a data or address-space limit, which bounds one
    // process and says nothing of what the group may hold.
    it("keeps the computer's own figures when only the process has a limit", async () => {
      vi.spyOn(process, "constrainedMemory").mockReturnValue(GIB);
      linux({ ...files, [`${group}/memory.high`]: "max\n", [`${group}/memory.max`]: "max\n" });
      expect(await readResourceMemory()).toEqual({ ...wholeComputer, swapUsedBytes: 2048 });
    });

    it("keeps the computer's own figures where the limit cannot be read", async () => {
      linux({});
      expect(await readResourceMemory()).toEqual(wholeComputer);
    });

    // cgroup v1's own names: `total_` counts the groups below, and it lists no reclaimable slab.
    const v1Files = (folder: string) => ({
      [`${folder}/memory.limit_in_bytes`]: `${GIB}\n`,
      [`${folder}/memory.usage_in_bytes`]: `${700 * 1024 ** 2}\n`,
      [`${folder}/memory.stat`]: `inactive_file 0\nactive_file 0\ntotal_inactive_file ${150 * 1024 ** 2}\ntotal_active_file ${50 * 1024 ** 2}\n`,
    });
    it.each([
      {
        // A hybrid host keeps the v2 line too, for a group with no memory files.
        host: "a hybrid host",
        cgroup: "9:cpu,cpuacct:/other\n4:memory:/docker/app\n0::/docker/app\n",
        folder: "/sys/fs/cgroup/memory/docker/app",
      },
      {
        // Docker shows a v1 container the host's path but mounts the group itself at the root.
        host: "a Docker container",
        cgroup: "4:memory:/docker/app\n",
        folder: "/sys/fs/cgroup/memory",
      },
    ])("reads what a cgroup v1 group holds, in $host", async ({ cgroup, folder }) => {
      linux({ "/proc/self/cgroup": cgroup, ...v1Files(folder) });
      expect(await readResourceMemory()).toEqual({
        totalBytes: GIB,
        limited: true,
        freeBytes: 524 * 1024 ** 2,
        availableBytes: 524 * 1024 ** 2,
      });
    });

    it("counts file cache as held where only the group's cache figures cannot be read", async () => {
      const { [`${group}/memory.stat`]: _stat, ...withoutStat } = files;
      linux(withoutStat);
      expect(await readResourceMemory()).toMatchObject({
        totalBytes: GIB,
        availableBytes: 324 * 1024 ** 2,
      });
    });

    it("gives no available memory where the group's usage cannot be read", async () => {
      const { [`${group}/memory.current`]: _usage, ...withoutUsage } = files;
      linux(withoutUsage);
      const memory = await readResourceMemory();
      expect(memory).toEqual({
        totalBytes: GIB,
        limited: true,
        freeBytes: GIB,
        swapUsedBytes: 2048,
      });
      expect(memory && validResourceMemory(memory)).toBe(true);
      expect(memory && memoryUsedBytes(memory)).toBeUndefined();
    });
  });
});
