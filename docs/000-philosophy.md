# 000 Philosophy

dsh-superagent is a framework, and also a way of working with an agent. Its core principle:

**Take as little human attention as possible, and give as much value as possible.**

Every part of the project is judged by the attention it costs. A message, a notification, a question, a panel element and a paragraph of documentation each cost someone's attention, and each has to give more value than that, or it is removed.

## What follows for the agent

- **It acts only when asked, or when a written rule allows it.** A request counts when a user speaks to a **Superagent Router** conversation or when an authorized rule admits a candidate.
- **It speaks only when a person must act or can use a result.** It confirms a request once and names what it will do. It stays quiet while it works. It writes again when a result is ready, when it needs a decision, or when it cannot finish. Messages are short and return to the Router conversation where the request was made.
- **It asks one concrete question at a time,** in a structured form, so the question reaches the person instead of staying inside a long report.
- **It stops by impact, not by effort.** A local change goes as far as a reviewable result. A change that needs a design decision stops with a clear question.
- **It reports honestly.** A draft is marked unfinished, a failure is reported as a failure, and a limit is never bypassed to avoid asking.

## What follows for the design

- **Few concepts.** The design has only its domain concepts, such as a Source, Thread, Eval, Mandate and Ticket, and their concrete DeepSeek Harness implementations.
- **Zero configuration burden.** Prompts, policies and runtime defaults are built in rather than exposed as settings forms. Users start work simply by choosing the **Superagent Router** preset in chat.
- **A read-only board that shows only Ticket progress.** Opening **Superagent** in the sidebar shows a pure 4-column stage Kanban board (`Pending`, `Working`, `Waiting for a Trigger`, `Ended`) with one-click jumps to the Router conversation and Executor Session. All task lifecycle actions happen through conversation, not competing UI buttons.
- **Documents read in order.** Each numbered document builds only on the ones before it, so a reader never needs a concept that has not been introduced yet.

## Responsibility

Every message the agent sends costs human attention, and the operator is responsible for how it is used:

- **Give clear goals in Router conversations.** Let the Router split independent work into separate Tickets and forward follow-ups to live Executors.
- **Keep conversations focused.** Reply in the Router conversation when answering a Ticket's question or stopping work; inspect the Executor Session when reviewing low-level details.
- **Own what is delivered.** Review what Executors produce in their Ticket directories before shipping it.

The goal is the right help at the right time, and nothing at any other time.
