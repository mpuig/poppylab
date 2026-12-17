import { expect, it } from "vitest";
import { projectConnectionStatus } from "./connection-status";

const company = {
  name: "A Company",
  origin: "https://company.example",
  accessLost: false,
  signedIn: false,
  signingIn: false,
  scopes: ["fixture-private-scope"],
};

it("does not disclose companies from an inactive conversation", () => {
  for (const state of [undefined, { active: false, companies: [company] }])
    expect(projectConnectionStatus(state)).toEqual({
      ok: false,
      error: "Current connection status is unavailable.",
    });
});

it("projects only company identity and status in conversation order", () => {
  const companies = [
    company,
    { ...company, signingIn: true },
    { ...company, signedIn: true, signingIn: true },
    { ...company, signedIn: true, accessLost: true },
  ];
  expect(projectConnectionStatus({ active: true, companies })).toEqual({
    ok: true,
    companies: ["signed_out", "signing_in", "signed_in", "access_lost"].map(
      (status) => ({ name: company.name, origin: company.origin, status }),
    ),
  });
  expect(projectConnectionStatus({ active: true, companies: [] })).toEqual({
    ok: true,
    companies: [],
  });
});
