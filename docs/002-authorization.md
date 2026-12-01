# 002 Authorization

Authorization determines who may start work and what that work may include. This document builds on [001 Domain model](001-domain.md).

The host enforces allowed lists, rules and Mandates. Messages, comments and quoted documents are inputs to a decision; they cannot change those permissions.

## Two paths for a Trigger

### Eval: deciding whether to start work

The Source records whether a message addresses the agent (`direct` for a message in a `Superagent Router` conversation, or `mention` on multi-party Sources). The gate checks the sender and the Source's Policy:

- An allowed person who addresses the agent makes an explicit request.
- A person's follow-up on a Thread with Tickets follows the subscription rules below.
- Other human messages use the admission table for their receiving scope.
- A bot on a Source's bot list can produce at most an inferred candidate, never an explicit request.

### Subscriptions: continuing existing work

In a shared DSH Router conversation, each human message is evaluated separately before a selected Ticket can receive it. For other Sources with thread fan-out, every message on a subscribed Thread reaches its subscribed Tickets as context. This delivery bypasses the gate and grants no new authority. Each Ticket remains limited by its Mandate.

A person's message on a Ticket's own Thread belongs to that Ticket's Executor to decide. The same applies when the Router Session attaches a message to a Ticket. While an Executor owns the message, it takes no Eval and gets no Decision. Each Executor either handles the request within its Ticket's scope or hands it back for routing elsewhere.

The Router Session receives a follow-up notice. While an Executor owns the message, the Router Session may only stop work on the person's request; accept, attach, ignore and requeue are refused.

### Handing back and releasing follow-ups

An Executor hands a message back once when it asks for work beyond the Ticket's scope or belongs to another Ticket. The Ticket keeps its Subscription. If an attached Thread is unrelated, the Executor hands back the messages it owns there.

A message goes to a fresh Eval only after no Ticket still owns it. Its candidate includes the Executors' reasons. The gate judges it as an ordinary message on that Thread, and the Router Session can accept it, attach it elsewhere or ignore it.

When a Ticket ends, it releases follow-ups its Executor did not read or take up. Each released message goes to Eval when no other Ticket owns it. A stop ends only the stopped Ticket's work.

### Context-only subscriptions

An Executor can follow a related Thread for context. Its messages reach the Ticket but grant no authority or follow-up strength. Human messages there do not resume an ended Ticket unless the Router Session attaches a message from that Thread. Notes from the Router Session about other work are also context only.

## Strength

| Strength | Cases |
| --- | --- |
| explicit | A person on the list addresses the agent (such as `local` in a DSH `Superagent Router` conversation), or follows up on a Thread that already has a Ticket; a cell of the admission table set to explicit request |
| inferred | A person not on the list follows up on a Thread with a Ticket, unless their cell of the admission table is explicit; a cell of the admission table set to inferred candidate; a listed bot's message in an observed scope |
| not admitted | Any unlisted bot's message, everything the admission table ignores, and every inferred case while the accept mode is `off` |

## Admission

Each Source's Policy has an admission table whose rows are receiving scopes. On the built-in `dsh` Source, `local` is seeded as an allowed sender on startup and direct Router conversation turns are admitted with explicit strength.

| Cell | Choices | Default |
| --- | --- | --- |
| On the list, not addressing the agent | inferred, ignore | inferred |
| Not on the list, addressing the agent | explicit, inferred, ignore | ignore |
| Not on the list, not addressing the agent | inferred, ignore | ignore |

## Routing candidates

A Router Session routes explicit candidates with `orchestrator_route`. One call can contain several accept, attach, stop or ignore decisions. Each item is processed independently: a refused item or a missing field does not prevent the others from running.

An inferred candidate normally needs a full assessment (`orchestrator_eval`, `orchestrator_eval_read`, `orchestrator_eval_decide`), unless its card clearly touches no enabled rule, in which case `orchestrator_route` may ignore it directly (`ignoredFromCard`). Accepting an inferred candidate always requires an assessment.

## Accept mode and rules

| Mode | Effect |
| --- | --- |
| `off` | Nothing inferred becomes a candidate |
| `observe` (default) | Inferred candidates are assessed; a positive assessment is recorded as ignore marked "would accept", and nothing is accepted |
| `auto` | A positive assessment of an inferred candidate accepts it |

Explicit requests in `Superagent Router` conversations work in every mode.

## Resume and stop

An ended Ticket keeps its Mandate. A routed follow-up in a DSH conversation, or a person's message on one of its own subscription-based Threads, resumes the same work without a new Eval or Decision, provided Mandate revalidation against the current Policy still passes.

Only three operations change a Mandate: accept creates it, a person's stop withdraws it, and failed revalidation revokes it. A Ticket stopped by a person (by asking the Router in chat to stop it) stays ended and receives nothing more; new work there requires a new accept.

## When Eval does not finish

The time limit starts when the candidate reaches its Router Session. An expired Eval queues its Triggers for another attempt; after two consecutive retries, the third expiry records `unavailable`. The `evals` health entry reports unresolved unavailable Decisions from the last hour.
