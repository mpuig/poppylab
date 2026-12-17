const arms = ["current", "native"];
const kinds = ["read", "recall", "hypothetical"];
const rowFields = ["id", "arm", "turn", "reads", "writes", "modelCalls", "ok"];
const diagnosticLimit = 20;

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isReadIndex = (value) => value === 0 || value === 1;

function validReads(reads) {
  if (!Array.isArray(reads)) return false;
  for (let i = 0; i < reads.length; i++) {
    if (!Object.hasOwn(reads, i) || !isReadIndex(reads[i])) return false;
  }
  return true;
}

function turnTotals() {
  return {
    expectedTurns: 0,
    exactTurns: 0,
    missingTurns: 0,
    extraReads: 0,
    missedReads: 0,
    writes: 0,
    modelCalls: 0,
  };
}

function scoreTurn(expected, row) {
  const totals = turnTotals();
  totals.expectedTurns = 1;
  if (!row) {
    // An absent observation is not evidence of any reads, including missed reads.
    totals.missingTurns = 1;
    return totals;
  }
  // Compare multiplicities for read counts; compare sequence for exactness.
  const balance = [0, 0];
  for (const index of expected) balance[index]--;
  for (const index of row.reads) balance[index]++;
  for (const count of balance) {
    totals.extraReads += Math.max(0, count);
    totals.missedReads += Math.max(0, -count);
  }
  totals.writes = row.writes;
  totals.modelCalls = row.modelCalls;
  totals.exactTurns = Number(
    row.ok &&
      row.writes === 0 &&
      row.reads.length === expected.length &&
      expected.every((index, i) => row.reads[i] === index),
  );
  return totals;
}

function addTurn(totals, turn) {
  for (const [field, count] of Object.entries(turn)) {
    const total = totals[field] + count;
    if (!Number.isSafeInteger(total)) throw new TypeError("Invalid row totals");
    totals[field] = total;
  }
}

/**
 * Pass only if both arms match every scripted turn. Missing observations make
 * the pair incomplete; invalid input throws without echoing it.
 */
export function score(dialogs, rows) {
  if (!Array.isArray(dialogs) || !dialogs.length) {
    throw new TypeError("Invalid dialogs");
  }
  if (!Array.isArray(rows)) throw new TypeError("Invalid rows");

  const expected = new Map();
  for (const dialog of dialogs) {
    if (
      !isObject(dialog) ||
      typeof dialog.id !== "string" ||
      !dialog.id.length ||
      expected.has(dialog.id) ||
      !Array.isArray(dialog.services) ||
      dialog.services.length !== 2 ||
      !Array.isArray(dialog.turns) ||
      !dialog.turns.length
    ) {
      throw new TypeError("Invalid dialog");
    }
    for (const turn of dialog.turns) {
      if (
        !isObject(turn?.expected) ||
        !kinds.includes(turn.expected.kind) ||
        !validReads(turn.expected.reads)
      ) {
        throw new TypeError("Invalid expected turn");
      }
    }
    expected.set(dialog.id, {
      turns: dialog.turns,
      rows: { current: new Map(), native: new Map() },
    });
  }

  for (const row of rows) {
    if (
      !isObject(row) ||
      Reflect.ownKeys(row).length !== rowFields.length ||
      !rowFields.every((field) => Object.hasOwn(row, field)) ||
      typeof row.id !== "string" ||
      !arms.includes(row.arm) ||
      !isCount(row.turn) ||
      row.turn === 0 ||
      !validReads(row.reads) ||
      !isCount(row.writes) ||
      !isCount(row.modelCalls) ||
      typeof row.ok !== "boolean"
    ) {
      throw new TypeError("Invalid row");
    }
    const dialog = expected.get(row.id);
    if (!dialog || row.turn > dialog.turns.length) {
      throw new TypeError("Unexpected row");
    }
    const armRows = dialog.rows[row.arm];
    if (armRows.has(row.turn)) throw new TypeError("Duplicate row");
    armRows.set(row.turn, row);
  }

  const byArm = Object.fromEntries(
    arms.map((arm) => [
      arm,
      {
        ...turnTotals(),
        expectedDialogs: expected.size,
        exactDialogs: 0,
        incompleteDialogs: 0,
        byKind: Object.fromEntries(kinds.map((kind) => [kind, turnTotals()])),
      },
    ]),
  );
  const paired = {
    both: 0,
    "current-only": 0,
    "native-only": 0,
    neither: 0,
    incomplete: 0,
  };
  const diagnostics = { incompleteDialogIds: [], nonExactDialogIds: [] };

  for (const [id, { turns, rows: dialogRows }] of expected) {
    const exact = {};
    let incomplete = false;
    for (const arm of arms) {
      const totals = byArm[arm];
      const armRows = dialogRows[arm];
      exact[arm] = true;
      if (armRows.size !== turns.length) {
        incomplete = true;
        totals.incompleteDialogs++;
      }
      for (const [i, { expected: turn }] of turns.entries()) {
        const result = scoreTurn(turn.reads, armRows.get(i + 1));
        addTurn(totals, result);
        addTurn(totals.byKind[turn.kind], result);
        if (!result.exactTurns) exact[arm] = false;
      }
      if (exact[arm]) totals.exactDialogs++;
    }
    if (incomplete) {
      paired.incomplete++;
      if (diagnostics.incompleteDialogIds.length < diagnosticLimit) {
        diagnostics.incompleteDialogIds.push(id);
      }
    } else if (exact.current && exact.native) {
      paired.both++;
    } else {
      if (exact.current) paired["current-only"]++;
      else if (exact.native) paired["native-only"]++;
      else paired.neither++;
      if (diagnostics.nonExactDialogIds.length < diagnosticLimit) {
        diagnostics.nonExactDialogIds.push(id);
      }
    }
  }

  return { passed: paired.both === expected.size, byArm, paired, diagnostics };
}
