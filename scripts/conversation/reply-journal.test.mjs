import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openJournal } from "../../packages/pap-channel/scripts/reply-journal.mjs";

const record = {
  binding: "private-workspace",
  generation: "alice-1",
  id: "q",
  revision: "1",
  option: "private-option",
  attempt: "first",
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "poppy-journal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { path: join(dir, "test.sqlite"), key: randomBytes(32) };
}

test("two journal connections cannot dispatch the same revision or retire a newer owner", (t) => {
  const { path, key } = fixture(t);
  const a = openJournal(path, key),
    b = openJournal(path, key);
  const rows = () => b.pending(record.binding, record.generation);
  try {
    const other = { ...record, attempt: "next", option: "another" };
    assert.equal(a.reserve(record), true);
    assert.equal(b.reserve(other), false);
    assert.deepEqual(b.pending(record.binding, "alice-2"), []);
    assert.deepEqual(b.pending("other", record.generation), []);
    b.removeExact(other);
    assert.deepEqual(rows(), [record]);
    a.removeExact(record);
    assert.equal(b.reserve(other), true);
    a.removeExact(record);
    assert.deepEqual(rows(), [other]);
    for (let i = 1; i < 20; i++)
      assert.equal(a.reserve({ ...record, id: `q${i}` }), true);
    assert.equal(b.reserve({ ...record, id: "overflow" }), false);
    assert.equal(rows().length, 20);
  } finally {
    a.close();
    b.close();
  }
});

test("reopened journal reads authenticated records and rejects a transplanted ciphertext", (t) => {
  const { path, key } = fixture(t);
  const a = openJournal(path, key);
  try {
    a.reserve(record);
    a.reserve({ ...record, id: "different" });
  } finally {
    a.close();
  }
  for (const value of [record.option, record.binding])
    assert.equal(readFileSync(path).includes(value), false);
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "UPDATE replies SET (iv,tag,body)=(SELECT iv,tag,body FROM replies WHERE rowid=1) WHERE rowid=2",
    );
  } finally {
    db.close();
  }
  const b = openJournal(path, key);
  try {
    assert.throws(() => b.pending(record.binding, record.generation));
  } finally {
    b.close();
  }
});
