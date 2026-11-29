/**
 * TEST ONLY: the lab's five Companies as the playground configures them
 * (`labCatalog` in pap-core), checked as the runtime checks a catalog, for
 * the tests that read routing and naming as the playground has them.
 * Production code never imports the lab's list (`eslint.config.mjs`).
 */
import { labCatalog } from "@poppy-lab/pap-core";
import { checkedCatalog, type CatalogCompany } from "./company-catalog";

/** `origin` says where the playground runs: its local addresses on localhost. */
export const labCatalogFixture = (
  origin = "http://localhost:3000",
): readonly CatalogCompany[] => checkedCatalog(labCatalog(origin), true);
