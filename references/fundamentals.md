# Engineering fundamentals, by what the change touches

Read only the sections for areas the slice touches. Each question either has an answer you can write into the plan (a decision, a check, or a risk with Detect and Fallback), or it doesn't apply. Don't paste these questions into the plan.

## Algorithms and data structures
- What is n today, and what is it in a year? Is any loop over n inside another loop over n?
- Is the structure right for the access pattern: a map for lookups, a set for membership, a heap for top-k?
- Where are the boundaries: empty input, one element, the maximum, off-by-one at page or window edges?

## Concurrency and async
- What happens if this runs twice at once? If it runs twice in a row (idempotency)?
- Is concurrency bounded: pool sizes, `Promise.all` over user-sized lists, goroutines per request?
- What shared state is there, and what guards it? Is every await or lock released on the error path?
- Can a retry or a timeout leave work half-done?

## Databases
- Which queries does the change add, and which index serves each one? Run `EXPLAIN` on anything new against realistic data.
- Is there a query inside a loop? Batch it or join.
- Key design for NoSQL stores (Mongo, Dynamo): what is the partition key, does traffic spread across it, and can a hot tenant create a hot partition? This is a one-way door.
- Migrations: is it reversible, does it lock a large table, and can old and new code run against it at the same time (expand and contract)? See `safe-change.md`.

## Networking and the OS
- Does every outbound call have a timeout, and is the retry bounded and backed off with jitter?
- Are connections pooled and released? What about file descriptors under load?
- TLS verification, DNS caching, proxy settings: does the change assume any of them?

## Performance
- Which path is hot? Measure before and after with a command that goes in checks.json as a `perf` check with a threshold.
- What does the change allocate per request? What grows without bound (caches, queues, logs)?

## Distributed systems
- What happens on partial failure: the write succeeds and the ack is lost, or one of two services is down?
- Is there an "exactly once" assumption? The usual answer is at-least-once delivery plus idempotent handling.
- Can a retry storm happen: clients retrying in lockstep, or retries multiplying through layers?
- Is ordering assumed anywhere it isn't guaranteed?

## Testing and verification
- Does a check run the change for real? When a slice changes what a user sees, one `e2e` check starts the app, CLI or service and drives the changed flow. Running the change catches what tests of its parts miss.
- Does a rule have a property, not only examples? The four shapes that cover most rules:
  - **round-trip:** `decode(encode(x)) == x` (serializers, parsers, migrations up then down)
  - **invariant:** something that holds after every operation (a balance never negative, a list stays sorted, counts add up)
  - **idempotency:** doing it twice equals doing it once (retries, webhooks, `PUT`, migrations)
  - **equivalence:** the new code gives the same result as a simpler or older one (an optimisation, a rewrite)
- Is this a rewrite or a migration that must keep behaviour? Use a `differential` check: run old and new on the same inputs and compare. Normalise the noise first (timestamps, ids, ordering, whitespace), and keep a checked-in list of approved differences, so a new difference fails and an approved one doesn't.
- Is a test flaky? Find the cause (shared state, time, ordering, a race). Don't retry, sleep or skip it. If you can't find the cause, delete the test and log why.

## Web front end
- Which browsers must it run in? The repo answers first: `browserslist` in package.json, `.browserslistrc`, a `Browser Support:` line in CLAUDE.md or AGENTS.md (modern-web-guidance's convention), or the bundler's `build.target`. With none, assume Baseline Widely available (supported in every core browser for 30 months, web.dev/baseline) and log it under Assumptions.
- A polyfill or a UI component library is a new runtime dependency, so it's a one-way door. Prefer the native element with a feature-detected fallback, written as a Risk with Detect and Fallback.
- One `e2e` check drives the behaviour a user sees in a real browser: focus returns to the trigger, Esc closes, the page behind doesn't scroll. When the feature is newer than the target, run it in a second engine too (Playwright's webkit or firefox).
- A `perf` check carries a threshold on a lab number: LCP under 2.5 s or INP under 200 ms are the "good" bounds (web.dev/articles/vitals).
- If modern-web-guidance is installed, it supplies the API patterns; the plan names the support target and the checks, and doesn't restate them.

## Software design
- Does the change deepen an existing module or add a shallow one: a wrapper that passes calls through, or an interface with one implementation?
- Agents optimize locally. Does the change respect the boundaries and invariants the repo already has? Look for ADRs and module owners.
- Could this be done by deleting or changing something that exists instead of adding?

## LLM and agent features
- What does each step actually need in context? Name what gets dropped, cleared or moved into a subagent, and at what point.
- Is the prompt ordered static first, dynamic last (tools, then system, then messages)? Caching is a prefix match, so a change at any position invalidates everything after it.
- Silent cache invalidators:
  - a timestamp, user name or request ID in the system prompt
  - unsorted JSON in tool definitions
  - tools added or removed mid-session
  - a model switch
  - a change to thinking or effort settings

  Add a check that reads `usage.cache_read_input_tokens` across two identical-prefix requests and fails at zero.
- Do history edits conflict with caching? Pruning or rewriting earlier turns invalidates the cache from that point, and on current Claude models it drops later thinking blocks. Clear in large batches at a threshold, or start a fresh context at a natural boundary.
- What is the cost and latency per **completed task**, not per request? Add a `perf` check with a threshold on a fixed task set, and re-run it before changing model, effort or prompt.
- Untrusted text reaches the model (user input, documents, web pages, tool output). Read `security.md`, starting with the lethal trifecta.

## Security
Read `security.md`.
