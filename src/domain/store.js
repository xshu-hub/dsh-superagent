import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// SQLite JSON aggregate and durable effect table adapted from the upstream
// Store and Effects (see THIRD-PARTY-NOTICES.md). This is a new schema.
const applicationId = 0x53414730
const schemaVersion = 3

export function openStore(path) {
  if (typeof path !== 'string' || !path) throw new TypeError('Domain database path is required')
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path, { timeout: 5_000 })
  let closed = false
  let depth = 0
  // Adapted from the prototype's Store.atomic. No callbacks or dispatch can
  // run in this synchronous boundary; effects are only read after commit.
  function atomic(operation) {
    const level = depth
    const savepoint = `sa_atomic_${level}`
    db.exec(level ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE')
    depth++
    try {
      const value = operation()
      db.exec(level ? `RELEASE ${savepoint}` : 'COMMIT')
      return value
    } catch (error) {
      db.exec(level ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK')
      throw error
    } finally {
      depth--
    }
  }
  try {
    // Refuse unrelated and future databases before changing the journal mode.
    const readHeader = () => ({
      application: db.prepare('PRAGMA application_id').get().application_id,
      version: db.prepare('PRAGMA user_version').get().user_version,
    })
    function checkHeader() {
      const { application, version } = readHeader()
      if (application === applicationId && version >= 1 && version <= schemaVersion) return version
      if (application === 0 && version === 0 && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get()) return 0
      throw new Error(`Unsupported SuperAgent domain database (application=${application}, schema=${version})`)
    }
    checkHeader()
    // SQLite sidecars inherit the database mode on POSIX. On Windows the
    // caller's private state directory/ACL is the security boundary.
    if (path !== ':memory:' && process.platform !== 'win32') chmodSync(path, 0o600)
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON')
    atomic(() => {
      const version = checkHeader()
      if (version === schemaVersion) return
      if (version === 0) db.exec(`
        CREATE TABLE ticket (
          id TEXT PRIMARY KEY, worker_session_id TEXT NOT NULL UNIQUE,
          updated_at TEXT NOT NULL, value TEXT NOT NULL
        );
        CREATE INDEX ticket_updated ON ticket(updated_at DESC, id);
        CREATE TABLE receipt (
          id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, operation TEXT NOT NULL,
          ticket_id TEXT NOT NULL REFERENCES ticket(id), value TEXT NOT NULL
        );
        CREATE TABLE effect (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
          ticket_id TEXT NOT NULL REFERENCES ticket(id), kind TEXT NOT NULL CHECK(kind IN ('run', 'stop')),
          value TEXT NOT NULL, priority INTEGER NOT NULL, claimed_at TEXT
        );
        CREATE INDEX effect_ticket ON effect(ticket_id, kind, priority, seq);
        PRAGMA application_id=${applicationId};
      `)
      if (version < 2) db.exec(`
        CREATE TABLE router_notice (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
          ticket_id TEXT NOT NULL REFERENCES ticket(id), router_session_id TEXT NOT NULL, value TEXT NOT NULL
        );
        CREATE INDEX router_notice_session ON router_notice(router_session_id, seq);
      `)
      db.exec(`
        CREATE TABLE router_resident (
          slot INTEGER PRIMARY KEY CHECK(slot=1), session_id TEXT NOT NULL UNIQUE,
          created_at INTEGER CHECK(created_at IS NULL OR created_at>0)
        );
        PRAGMA user_version=${schemaVersion};
      `)
    })
  } catch (error) {
    db.close()
    throw error
  }
  const prepare = sql => db.prepare(sql)
  const queries = {
    all: prepare('SELECT value FROM ticket ORDER BY updated_at DESC, id'),
    get: prepare('SELECT value FROM ticket WHERE id = ?'),
    hasSession: prepare('SELECT 1 FROM ticket WHERE worker_session_id = ?'),
    insert: prepare('INSERT INTO ticket(id, worker_session_id, updated_at, value) VALUES (?, ?, ?, ?)'),
    save: prepare('UPDATE ticket SET updated_at = ?, value = ? WHERE id = ?'),
    receipt: prepare('SELECT fingerprint, operation, ticket_id, value FROM receipt WHERE id = ?'),
    insertReceipt: prepare('INSERT INTO receipt(id, fingerprint, operation, ticket_id, value) VALUES (?, ?, ?, ?, ?)'),
    enqueue: prepare('INSERT INTO effect(id, ticket_id, kind, value, priority) VALUES (?, ?, ?, ?, ?)'),
    effect: prepare('SELECT * FROM effect WHERE id = ?'),
    // Select only the head run of each ticket; an in-flight claimed row never
    // unblocks its successor. Independent stop effects take precedence.
    effects: prepare(`SELECT * FROM effect AS e WHERE NOT EXISTS (
      SELECT 1 FROM effect AS p WHERE p.ticket_id=e.ticket_id AND p.kind='run' AND e.kind='run'
      AND (p.priority < e.priority OR (p.priority=e.priority AND p.seq<e.seq)))
      ORDER BY CASE WHEN e.kind='stop' THEN 0 ELSE 1 END, e.seq`),
    ticketEffects: prepare('SELECT * FROM effect WHERE ticket_id = ? AND kind = ? ORDER BY priority, seq'),
    claim: prepare('UPDATE effect SET claimed_at = ? WHERE id = ? AND claimed_at IS NULL'),
    // Immutable effect IDs, not the coalescing prototype's mutable (kind,key)
    // rows. A late acknowledgement cannot remove a replacement effect.
    deleteEffect: prepare('DELETE FROM effect WHERE id = ?'),
    deleteTicketEffects: prepare('DELETE FROM effect WHERE ticket_id = ? AND kind = ?'),
    enqueueNotice: prepare('INSERT INTO router_notice(id, ticket_id, router_session_id, value) VALUES (?, ?, ?, ?)'),
    routerNotices: prepare(`SELECT value FROM router_notice AS n WHERE NOT EXISTS (
      SELECT 1 FROM router_notice AS p WHERE p.router_session_id=n.router_session_id AND p.seq<n.seq) ORDER BY seq`),
    deleteNotice: prepare('DELETE FROM router_notice WHERE id = ?'),
    resident: prepare('SELECT session_id AS sessionId, created_at AS createdAt FROM router_resident WHERE slot=1'),
    reserveResident: prepare('INSERT INTO router_resident(slot, session_id) VALUES (1, ?) ON CONFLICT(slot) DO NOTHING'),
    sealResident: prepare('UPDATE router_resident SET created_at=? WHERE slot=1 AND session_id=? AND created_at IS NULL'),
  }
  return {
    atomic,
    close() { if (!closed) { db.close(); closed = true } },
    resident: () => queries.resident.get(),
    reserveResident: sessionId => atomic(() => { queries.reserveResident.run(sessionId); return queries.resident.get() }),
    sealResident: (sessionId, createdAt) => atomic(() => {
      queries.sealResident.run(createdAt, sessionId)
      const resident = queries.resident.get()
      if (resident?.sessionId !== sessionId || resident.createdAt !== createdAt) throw new Error('Unexpected resident Router identity')
      return resident
    }),
    list: () => queries.all.all().map(row => JSON.parse(row.value)),
    get: id => parse(queries.get.get(id)),
    hasSession: id => Boolean(queries.hasSession.get(id)),
    insert: value => queries.insert.run(value.id, value.workerSessionId, value.updatedAt, JSON.stringify(value)),
    save: value => queries.save.run(value.updatedAt, JSON.stringify(value), value.id),
    receipt: id => queries.receipt.get(id),
    insertReceipt: (id, key, operation, value) => queries.insertReceipt.run(id, key, operation, value.id, JSON.stringify(value)),
    enqueue: (value, priority) => queries.enqueue.run(value.id, value.ticketId, value.kind, JSON.stringify(value), priority),
    effects: () => Array.from(queries.effects.iterate(), parseEffect),
    effect: id => parseEffect(queries.effect.get(id)),
    ticketEffects: (id, kind) => queries.ticketEffects.all(id, kind).map(parseEffect),
    claim: (id, at) => queries.claim.run(at, id).changes === 1,
    deleteEffect: id => queries.deleteEffect.run(id).changes === 1,
    deleteTicketEffects: (id, kind) => queries.deleteTicketEffects.run(id, kind),
    enqueueNotice: notice => queries.enqueueNotice.run(notice.id, notice.ticketId, notice.routerSessionId, JSON.stringify(notice)),
    routerNotices: () => queries.routerNotices.all().map(parse),
    deleteNotice: id => queries.deleteNotice.run(id).changes === 1,
  }
}

function parse(row) { return row ? JSON.parse(row.value) : undefined }
function parseEffect(row) {
  return row ? { ...parse(row), claimed: row.claimed_at !== null, claimedAt: row.claimed_at } : undefined
}
