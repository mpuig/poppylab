/** Disposable host adapter for the offline probe only. Not a key vault. */
import { Buffer } from "node:buffer";
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export function openJournal(path, key) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS replies (
    bucket TEXT NOT NULL, slot TEXT NOT NULL, nonce TEXT NOT NULL,
    iv BLOB NOT NULL, tag BLOB NOT NULL, body BLOB NOT NULL,
    PRIMARY KEY (bucket,slot))`);
  const hash = (...parts) =>
    createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
  const secret = createHmac("sha256", key)
    .update("reply journal encryption")
    .digest();
  const scope = (binding, generation) => hash("scope", binding, generation);
  const keys = (r) => {
    const bucket = scope(r.binding, r.generation);
    return [
      bucket,
      hash("slot", bucket, r.id, r.revision),
      hash("attempt", bucket, r.attempt, r.option),
    ];
  };
  const aad = (ids) => Buffer.from(JSON.stringify(ids));
  return {
    close: () => db.close(),
    reserve(record) {
      const ids = keys(record);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secret, iv);
      cipher.setAAD(aad(ids));
      const body = Buffer.concat([
        cipher.update(JSON.stringify(record)),
        cipher.final(),
      ]);
      return (
        db
          .prepare(
            `INSERT INTO replies SELECT ?,?,?,?,?,? WHERE
        (SELECT count(*) FROM replies WHERE bucket=?) < 20
        ON CONFLICT(bucket,slot) DO NOTHING`,
          )
          .run(...ids, iv, cipher.getAuthTag(), body, ids[0]).changes === 1
      );
    },
    pending(binding, generation) {
      return db
        .prepare("SELECT * FROM replies WHERE bucket=? LIMIT 21")
        .all(scope(binding, generation))
        .map((row) => {
          const decipher = createDecipheriv("aes-256-gcm", secret, row.iv);
          decipher.setAAD(aad([row.bucket, row.slot, row.nonce]));
          decipher.setAuthTag(row.tag);
          return JSON.parse(
            Buffer.concat([
              decipher.update(row.body),
              decipher.final(),
            ]).toString(),
          );
        });
    },
    removeExact(record) {
      db.prepare(
        "DELETE FROM replies WHERE bucket=? AND slot=? AND nonce=?",
      ).run(...keys(record));
    },
  };
}
