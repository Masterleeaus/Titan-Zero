# Smart Tasks (#613)

> **Current architecture — 23 December 2026:** [Final product architecture](https://github.com/Masterleeaus/Titan-Zero/blob/main/docs/FINAL_PRODUCT_ARCHITECTURE.md), [#615](https://github.com/Masterleeaus/Titan-Zero/issues/615), [#489](https://github.com/Masterleeaus/Titan-Zero/issues/489) and [#707](https://github.com/Masterleeaus/Titan-Zero/issues/707) govern: one native cleaning-business app, six lifecycle stages, 43 customer roles, five delivery surfaces and five public segments. Independent zero-hosted Free plugin and technical MVP have separate release gates. Source identifiers and dated evidence are not current product or deployment authority.

Smart Tasks are the third way Titan Zero's intelligence works, beside the Assistant you ask and the three launch Agent Teams
(#489). A Smart Task is a small rule a business owner turns on: "when this happens, check these things, then do
these steps". Most steps are plain actions. Free never calls hosted AI. Paid managed/BYOK steps can use approved bounded model assistance only when necessary and admitted under #710/#1089; #1120 trial drafts have separate permission.

The code is in `server/workforce/smart-tasks/`. It is a core with ports: nothing here talks to the database, the
AI model or a queue directly, and nothing is mounted on a route yet.

## A task, in order

1. **Trigger.** One of: a schedule (`every 1h`, `at 08:00` in the company's local time), a business event (for
   example `booking.created`), a threshold on a number, a webhook, or a manual start.
2. **Conditions.** Simple checks on the trigger's facts, all of which must pass. If any fails, the run is skipped,
   not failed.
3. **Steps.** Up to 20, run in order. Each is one of:
   - an **action** from the allowlist below;
   - an **AI step**, with a purpose, an instruction, named inputs from earlier steps, an output shape the answer
     must match, a token limit, and what to do if it fails (skip, or escalate);
   - a **stop**.
   A step may have its own `when` check and may read the output of earlier steps only.
4. **Escalation.** If a step still fails after its retries, the run times out, or an AI step falls back to a
   person, the task's escalation action runs once with the task name and the reason.

## Safety rules

- Actions come only from a fixed allowlist. Each has a risk: read, write, or **approval**. An approval action
  pauses the run until a person approves it, then the run resumes where it stopped.
- Every action names the canonical Titan Zero module whose records it touches: platform, business management, scheduling
  or workforce capability (#615). A Smart Task goes through that module, never another module's tables.
- The company comes from the task, never from the trigger's data. Conditions cannot read `companyId`, and the
  path reader refuses `__proto__`, `prototype` and `constructor`.
- Each trigger runs once: a run key (company, task, version, trigger) is claimed before any step, so a repeated
  event does nothing.
- Retries are limited, and each action gets an idempotency key (run key plus step id).
- The run has a time limit. Time spent waiting for approval does not count.
- At most 3 AI steps per task, at most 4,000 tokens per AI step, and the company's token budget is checked first.
- Schedules run no more often than every 15 minutes.
- The run receipt keeps step ids, outcomes and timing, not the data that passed through.

## Actions today

Read: `reports.daily_metrics`, `enquiries.find_duplicate`, `competencies.expiring`, `invoices.overdue_summary`.

Write: `staff_tasks.create`, `escalations.create`, `notify.managers`, `messages.draft`.

Needs approval: `messages.send`, `reminders.schedule`, `invoices.prepare`.

Adding one means adding it to `SMART_TASK_ACTIONS` in `actions.ts`, with its risk and module, and giving the
action port a handler for it.

## Lifecycle

A task is draft, active, paused or cancelled. A run is running, awaiting approval, completed, failed or cancelled.
`lifecycle.ts` holds the allowed moves. Only active tasks are registered for triggers.

## Templates

Six starting points, each made into a draft copy for the company with `instantiateTemplate`:

- New enquiry routing
- Booking confirmation reminder
- Daily business digest
- Overdue invoice check
- Credential expiry check
- Low stock alert

## Not done yet

- Storage for tasks and runs, and the approval queue.
- The real action port (calling each module) and the AI port (the shared runtime).
- Routes and the screens to create, test and switch tasks on.
- Wiring the event triggers to the live bridge events (`booking.created` and `message.received` are live today).
