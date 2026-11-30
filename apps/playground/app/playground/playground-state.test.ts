import { describe, expect, it } from "vitest";
import {
  ESPI_EXTENSION,
  FDX_EXTENSION,
  type DiscoveredCompany,
} from "@poppy-lab/pap-core";
import { companyFromView, type CompanyState } from "./company-state";
import { grantShown, statementsShown } from "./playground-state";

const listing = (name: string) =>
  ({
    requestedUrl: "https://bank.example",
    profile: { extensions: { [name]: {} } },
  }) as unknown as DiscoveredCompany;

const signedInWith = (
  name: string,
  more: Partial<CompanyState> = {},
): CompanyState => ({
  ...companyFromView({
    origin: "https://bank.example",
    name: "Bank",
    company: listing(name),
    signedIn: true,
    fdx: true,
    espi: true,
    fdxConsent: "c1",
    scopes: "fdx:ACCOUNT_BASIC fdx:STATEMENTS",
  }),
  ...more,
});
const without = (key: "grantId" | "company") => {
  const company = signedInWith(FDX_EXTENSION);
  delete company[key];
  return company;
};

describe("the grant and statements an account row shows", () => {
  it("shows the grant only with the extension on, signed in, with a grant", () => {
    expect(grantShown(signedInWith(FDX_EXTENSION))).toBe(true);
    expect(
      grantShown(signedInWith(FDX_EXTENSION, { extensionOn: false })),
    ).toBe(false);
    expect(grantShown(signedInWith(FDX_EXTENSION, { signedIn: false }))).toBe(
      false,
    );
    expect(grantShown(without("grantId"))).toBe(false);
    // No extension listed: nothing to show, whatever the flags say.
    expect(grantShown(without("company"))).toBe(false);
  });

  it("offers statements only for FDX, with their data cluster signed in", () => {
    expect(statementsShown(signedInWith(FDX_EXTENSION))).toBe(true);
    expect(
      statementsShown(
        signedInWith(FDX_EXTENSION, { scopes: "fdx:ACCOUNT_BASIC" }),
      ),
    ).toBe(false);
    expect(statementsShown(signedInWith(ESPI_EXTENSION))).toBe(false);
  });
});
