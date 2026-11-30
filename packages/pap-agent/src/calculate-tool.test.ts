import { describe, expect, it } from "vitest";
import { calculate, calculateTool, CALCULATE_LIMITS } from "./calculate-tool";

const result = (expression: string, options = {}) => {
  const out = calculate(expression, options);
  if ("error" in out) throw new Error(out.note);
  return out;
};

describe("calculate", () => {
  it.each([
    ["12345.00 - 183.78", "12161.22"],
    ["12345.00 - (99.95 + 83.83)", "12161.22"],
    ["0.1 + 0.2", "0.3"],
    ["0.3 - 0.1", "0.2"],
    ["1.1 * 1.1", "1.21"],
    ["4302500 / 100", "43025"],
    ["-5 + 2", "-3"],
    ["2 - -3", "5"],
    ["(10 / 4) * 2", "5"],
    ["(1 / 3) * 3", "1"],
    ["19.99 × 3", "59.97"],
    ["86.42 − 24", "62.42"],
    ["100 ÷ 8", "12.5"],
    [".5 + .25", "0.75"],
    ["2 + 3 * 4", "14"],
    ["(2 + 3) * 4", "20"],
    ["8 / 4 / 2", "1"],
    ["10 - 4 - 3", "3"],
    ["999999999999999999.99 + 0.01", "1000000000000000000"],
  ])("%s is exactly %s", (expression, exact) => {
    expect(result(expression)).toEqual({ result: exact, exact: true });
  });

  it("gives amounts to the currency's places, never rounding away what is there", () => {
    expect(result("12345 - 183.78", { currency: "USD" })).toEqual({
      result: "12161.22",
      exact: true,
      currency: "USD",
    });
    expect(result("0.1 + 0.2", { currency: "EUR" })).toEqual({
      result: "0.30",
      exact: true,
      currency: "EUR",
    });
    expect(result("1500 * 3", { currency: "JPY" })).toEqual({
      result: "4500",
      exact: true,
      currency: "JPY",
    });
    // More decimals than the currency has: rounded, and said so.
    expect(result("2.345 * 3", { currency: "USD" })).toEqual({
      result: "7.04",
      exact: false,
      rounded: "half away from zero, to 2 decimal places",
      currency: "USD",
    });
  });

  it("rounds a division that doesn't come out, and says how", () => {
    expect(result("100 / 3", { decimals: 2 })).toEqual({
      result: "33.33",
      exact: false,
      rounded: "half away from zero, to 2 decimal places",
    });
    expect(result("200 / 3", { decimals: 2 }).result).toBe("66.67");
    expect(result("-200 / 3", { decimals: 2 }).result).toBe("-66.67");
    expect(result("2.5", { decimals: 0 }).result).toBe("3");
    expect(result("-2.5", { decimals: 0 }).result).toBe("-3");
    expect(result("-0.001", { decimals: 2 }).result).toBe("0.00");
    // No places asked for: as many as the limit, and not exact.
    expect(result("1 / 3")).toEqual({
      result: "0.333333333333",
      exact: false,
      rounded: "half away from zero, to 12 decimal places",
    });
    expect(result("67.00 / 4", { decimals: 1 })).toEqual({
      result: "16.8",
      exact: false,
      rounded: "half away from zero, to 1 decimal place",
    });
  });

  it.each([
    ["12,345.00 - 183.78", "invalid_expression"],
    ["$12 - 3", "invalid_expression"],
    ["12 USD - 3", "invalid_expression"],
    ["2 ** 3", "invalid_expression"],
    ["(1 + 2", "invalid_expression"],
    ["1 + 2)", "invalid_expression"],
    ["1 +", "invalid_expression"],
    ["", "invalid_expression"],
    ["   ", "invalid_expression"],
    ["Math.random()", "invalid_expression"],
    ["1 / 0", "division_by_zero"],
    ["1 / (2 - 2)", "division_by_zero"],
    ["1".repeat(31), "too_large"],
    [`${"(".repeat(25)}1${")".repeat(25)}`, "too_large"],
    [Array.from({ length: 60 }, () => "1").join("+"), "too_large"],
    [
      Array.from({ length: 8 }, () => "999999999999999999").join("*"),
      "too_large",
    ],
  ])("refuses %s (%s)", (expression, reason) => {
    expect(calculate(expression)).toMatchObject({ error: reason });
  });

  it("is bounded in what it takes", () => {
    expect(calculate("1+".repeat(150) + "1")).toMatchObject({
      error: "invalid_expression",
    });
    expect(calculate(42)).toMatchObject({ error: "invalid_expression" });
    expect(calculate("1", { decimals: 13 })).toMatchObject({
      error: "invalid_option",
    });
    expect(calculate("1", { decimals: 1.5 })).toMatchObject({
      error: "invalid_option",
    });
    expect(calculate("1", { currency: "usd" })).toMatchObject({
      error: "invalid_option",
    });
    expect(CALCULATE_LIMITS.expression).toBe(200);
  });

  it("is the agent's own tool, with nothing of a Company's in its result", async () => {
    const tool = calculateTool();
    expect(tool.description).toContain("The agent's own working");
    const out = await tool.execute({
      expression: "12345.00 - 183.78",
      currency: "USD",
    });
    expect(out).toEqual({ result: "12161.22", exact: true, currency: "USD" });
    expect(out).not.toHaveProperty("untrusted_company_content");
  });
});
