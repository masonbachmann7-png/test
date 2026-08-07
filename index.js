// Order lookup service — the Tier A rehearsal app.
//
// A small, honest express app with two REAL bugs of the kind BugStack is
// supposed to fix. Nothing here says "demo": triage has no test/demo bucket
// and can legitimately decline a synthetic-looking error, so the bugs are the
// ordinary kind — an unguarded lookup and an unguarded aggregation.
//
// The two bugs have DIFFERENT fingerprints on purpose. Ingest dedup is keyed
// per fingerprint per UTC-day: only the first-ever throw of a fingerprint
// drives the loop, so if the first route's signal is lost to a transient
// (Redis blip at the wrong moment), the second route is the retry — do NOT
// re-hit the first one and wonder why nothing happens.
//
// SDK wiring is exactly what the wizard's manual tab prescribes, no more.

const express = require('express')
const { initBugStack, bugstackErrorHandler } = require('bugstack-sdk/express')
const _ = require('lodash')

// FAIL LOUD, START NOTHING. The SDK's default endpoint is localhost:3001 and
// its failed sends are silent by design — so a missing key or endpoint does
// not error, it just makes the whole rehearsal quietly prove nothing. That is
// exactly what happened on the first run: `VAR=x npm start` is bash syntax,
// does not exist in PowerShell/cmd, and the app came up happily pointing at a
// dead localhost port. Windows-native setup:
//
//   PowerShell:  $env:BUGSTACK_API_KEY = "<key>"; npm start
//   cmd:         set BUGSTACK_API_KEY=<key> && npm start
//   bash:        BUGSTACK_API_KEY=<key> npm start
//
if (!process.env.BUGSTACK_API_KEY) {
  console.error('BUGSTACK_API_KEY is not set — refusing to start.')
  console.error('PowerShell:  $env:BUGSTACK_API_KEY = "<key>"; npm start')
  process.exit(1)
}

// The endpoint is pinned in code so it cannot be lost to shell syntax; the
// env var can still override it (e.g. to point at a local stack). debug:true
// so every send and every send-FAILURE prints — a rehearsal must never fail
// invisibly.
const ENDPOINT =
  process.env.BUGSTACK_ENDPOINT || 'https://dashboard.bugstack.ai/api/ingest/sdk'

const app = express()
app.use(
  initBugStack({
    apiKey: process.env.BUGSTACK_API_KEY,
    endpoint: ENDPOINT,
    debug: true,
  }),
)
console.log(`[rehearsal] errors will be sent to ${ENDPOINT}`)

// Seed data. Note order 1003 is present but malformed (no items) — realistic:
// a partially-migrated row.
const orders = {
  1001: { customer: 'acme', items: [{ sku: 'A-1', total: 40 }, { sku: 'A-2', total: 60 }] },
  1002: { customer: 'globex', items: [{ sku: 'B-1', total: 125 }] },
  1003: { customer: 'initech' },
}

app.get('/', (_req, res) => {
  res.json({ ok: true, service: 'order-lookup', orders: Object.keys(orders).length })
})

// BUG 1 — unguarded lookup. GET /orders/9999 → orders[9999] is undefined →
// TypeError reading 'customer' → 500 through the error handler → BugStack.
// The fix a maintainer (or BugStack) would write: 404 on unknown id.
app.get('/orders/:id', (req, res) => {
  const order = orders[req.params.id]
  res.json({
    id: req.params.id,
    customer: order.customer,
    itemCount: (order.items || []).length,
  })
})

// BUG 2 — unguarded aggregation, a DIFFERENT fingerprint for the retry path.
// GET /orders/1003/total → order.items is undefined → .reduce throws a
// TypeError with a different message and frame than bug 1 → 500. (Not
// written with lodash on purpose: _.sumBy forgives nil collections and
// returns 0 — no error, no signal.) The fix: default missing items to [].
app.get('/orders/:id/total', (req, res) => {
  const order = orders[req.params.id]
  const total = order.items.reduce((sum, item) => sum + item.total, 0)
  res.json({ id: req.params.id, total })
})

// Lodash earns its place in the manifest honestly: a sorted listing route.
// (The pinned 4.17.20 is CVE-eligible — that is Tier A's dependency-agent
// bait, and it must be genuinely imported or the scan finding is hollow.)
app.get('/orders', (_req, res) => {
  const list = Object.entries(orders).map(([id, o]) => ({ id, customer: o.customer }))
  res.json(_.orderBy(list, ['customer'], ['asc']))
})

// BUG 3 — unguarded aggregate, the post-deploy rehearsal fingerprint.
// GET /summary walks every order and reads items.length; order 1003 has no
// items, so this throws "Cannot read properties of undefined (reading
// 'length')" — a message and frame distinct from bugs 1 and 2, which are
// dedup-burned for the UTC day they were first thrown. The fix: skip or
// default malformed rows.
app.get('/summary', (_req, res) => {
  const totalItems = Object.values(orders)
    .map((order) => (order.items || []).length)
    .reduce((a, b) => a + b, 0)
  res.json({ orders: Object.keys(orders).length, totalItems })
})

app.use(bugstackErrorHandler())

const port = process.env.PORT || 3000
app.listen(port, () => {
  console.log(`order-lookup listening on :${port}`)
})
