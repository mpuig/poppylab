import { describe, expect, it } from "vitest";
import {
  companyById,
  LAB_COMPANIES,
  labSites,
  LOCAL_COMPANY_ORIGINS,
  LOCAL_ORIGINS,
  nextFreeCompanyPort,
  RESERVED_LOCAL_PORTS,
} from "./index.ts";

describe("Company registry (LAB_COMPANIES)", () => {
  it("exports frozen registry and reserved ports", () => {
    expect(Object.isFrozen(LAB_COMPANIES)).toBe(true);
    expect(Object.isFrozen(RESERVED_LOCAL_PORTS)).toBe(true);
    expect(RESERVED_LOCAL_PORTS).toEqual({
      playground: 3000,
      voice: 4600,
      directory: 4700,
    });
  });

  it("stays in parity with LOCAL_ORIGINS and LOCAL_COMPANY_ORIGINS", () => {
    expect(LOCAL_ORIGINS.playground).toMatch(/^http:\/\/localhost:\d+$/);
    for (const company of LAB_COMPANIES) {
      const origin = LOCAL_ORIGINS[company.id];
      const parsed = new URL(origin);
      expect(parsed.protocol).toBe("http:");
      expect(parsed.hostname).toBe(company.localHost);
    }
    expect(LOCAL_COMPANY_ORIGINS).toEqual(
      LAB_COMPANIES.map((company) => LOCAL_ORIGINS[company.id]),
    );
  });

  it("stays in parity with labSites for both local and public origins", () => {
    const publicSites = labSites("https://poppylab.dev").slice(2);
    expect(publicSites).toHaveLength(LAB_COMPANIES.length);
    for (const [index, company] of LAB_COMPANIES.entries()) {
      expect(publicSites[index]).toEqual({
        id: company.id,
        label: company.label,
        words: company.words,
        topics: company.topics,
        area: company.area,
        url: company.publicOrigin,
      });
    }

    const localSites = labSites(LOCAL_ORIGINS.juniper).slice(2);
    expect(localSites.map((site) => site.url)).toEqual(
      LAB_COMPANIES.map((company) => LOCAL_ORIGINS[company.id]),
    );
  });

  it("records explicit deviceSignIn and keylessDemoChange flags", () => {
    const withDeviceSignIn = LAB_COMPANIES.filter(
      (company) => company.deviceSignIn,
    ).map((company) => company.id);
    expect(withDeviceSignIn).toEqual([
      "juniper",
      "lantern",
      "northwind",
      "fernwick",
    ]);
    expect(companyById("harborline")?.deviceSignIn).toBe(false);

    expect(
      Object.fromEntries(
        LAB_COMPANIES.map((company) => [company.id, company.keylessDemoChange]),
      ),
    ).toEqual({
      juniper: true,
      lantern: true,
      harborline: true,
      northwind: true,
      fernwick: false,
    });
  });

  it("looks up Companies by id with companyById", () => {
    expect(companyById("juniper")?.label).toBe("Juniper Market");
    expect(companyById("fernwick")?.localPort).toBe(4500);
    expect(companyById("nonexistent")).toBeUndefined();
  });

  it("allocates the next free port skipping reserved and used ports", () => {
    expect(nextFreeCompanyPort()).toBe(4800);
    expect(nextFreeCompanyPort([...LAB_COMPANIES, { localPort: 4800 }])).toBe(
      4900,
    );
    expect(nextFreeCompanyPort([])).toBe(4100);
    expect(
      nextFreeCompanyPort([
        { localPort: 4100 },
        { localPort: 4200 },
        { localPort: 4300 },
        { localPort: 4400 },
        { localPort: 4500 },
      ]),
    ).toBe(4800);
  });
});
