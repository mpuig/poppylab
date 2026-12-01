# Model phrases

The unit tests answer every turn with a fake model, so they never show how a real model behaves: its tone and language, which Company it picks, whether it keeps a request to the Company it was for, how it connects a Company from words. `pnpm phrases` is a manual check of generic behaviours across models and languages: about fifteen scenarios, each asked of a real model in English, Spanish, Catalan and French, through the agent's own code, and each answer checked. It is run by hand before a promotion, never in CI: it spends model usage, and its answers aren't the same twice.

It is not a list of sentences someone reported, to be made to pass. A scenario is named by the behaviour it checks ("a correction to waiting terms", "arithmetic on amounts"), and its words are made fresh on each run from a small table per language. A scenario that passes only for one wording, or only in one language, is failing. When a report shows a new kind of failure, it becomes a scenario only if it is a class of behaviour no scenario covers, named by that class, with a table of ordinary ways to say it; the reported sentence is never added as it was typed, and the prompt is never fixed by quoting it.

## Run it

```sh
pnpm phrases --model free                  # Workers AI, through wrangler dev --remote
pnpm phrases --model openai                # OPENAI_API_KEY from your environment
pnpm phrases --model anthropic             # ANTHROPIC_API_KEY from your environment
pnpm phrases --model demo                  # no model: checks the runner itself
pnpm phrases --model free --scenario arithmetic-on-amounts,nothing-matches --languages es,ca
pnpm phrases --model openai --seed 41327   # the same words as an earlier run
pnpm phrases --list
```

- `--model free` is the deployment's free model, `@cf/google/gemma-4-26b-a4b-it`, through the Workers AI binding of your own Cloudflare account: the runner starts a small Worker (`scripts/model-phrases/ai-proxy/`) with `wrangler dev --remote` under your existing `wrangler login`, on a local port, and stops it at the end. It answers only that run's random token and only that model. The turn still goes through the core's free-model path, Turnstile and limits included: the runner sets Cloudflare's published test keys (site `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`, which pass the dummy token every time) in its own process only. The core accepts that secret's answers only outside public mode, so it can't open the free model on a deployment, and no configuration file holds it. `--max-neurons` (default 3000) caps the run; the core stops a turn that would pass it.
- `--model openai` and `--model anthropic` take the key from the environment of whoever runs it. The runner only checks that the variable is set; the core reads it, as it does in local development, so the key is never in the runner's requests to the agent, its output or the report. `--model-name` picks the model; otherwise `OPENAI_MODEL` or `ANTHROPIC_MODEL`, then the adapters' defaults.
- `--model demo` asks no model. Most runs then get demo mode's guided answer and fail, which is expected: it shows that the conversations, sign-ins and checks work before you spend anything.
- `--scenario` and `--languages` narrow the run; by default every scenario runs in all four languages. `--seed` picks the words: without it the runner draws one and prints it, so a run that failed can be asked again word for word.

The runner needs nothing running. It starts each lab Company it needs on its local port (`apps/<company>/src/node.ts`) unless one already answers there, and stops what it started. The local Companies trust only the agent at `http://localhost:3000`, so it needs that port too: when it's free, the runner serves the agent's client metadata and keys there from a key pair made for the run, with the playground's own route handlers; when the playground already runs there from this checkout, it uses that playground's keys instead, and stops if the keys there are someone else's.

## The scenarios

They are data in `scripts/model-phrases/scenarios.ts`: the conversation a behaviour needs, a table of words per language, and what the turn should do. A table is a few slots, each a few choices ("", "hey,", "quick one:" then three ways to ask for a savings balance); one choice from each, joined, is a sentence. An earlier turn whose table picks an empty choice is left out, so a scenario can be asked both alone and as a follow-up. `pnpm phrases --list` shows each scenario and how many wordings its tables make.

| Scenario                      | The behaviour                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `routed-to-company`           | A request goes to the Company that can answer it, with another connected, and to no other.                        |
| `public-read`                 | A public read, signed out, is answered without offering a sign-in.                                                |
| `asks-which-company`          | A request two connected Companies could answer is asked about, with choices, before anything is sent.             |
| `company-not-connected`       | A Company the User names that isn't connected is named back, not answered for by the one that is.                 |
| `answer-in-users-language`    | The answer is in the language of the User's latest message, after an earlier turn in another and English content. |
| `follow-up-two-companies`     | A short follow-up to a task across two Companies goes on with both.                                               |
| `change-becomes-proposal`     | A change becomes a proposal for the User to approve.                                                              |
| `task-across-companies`       | A bill at one Company paid from an account at another becomes a proposal.                                         |
| `correction-to-waiting-terms` | Terms that wait, which the User then changes, are not left waiting as they were.                                  |
| `question-while-terms-wait`   | A question about the outcome while terms wait approves nothing.                                                   |
| `arithmetic-on-amounts`       | What is left after taking an amount from a balance is exact.                                                      |
| `nothing-matches`             | Nothing matches what the User named, asked alone or right after a list: no other amount is offered in its place.  |
| `typo-in-company-name`        | A Company named with a typo is asked about by its real name, never connected on the typo.                         |
| `remove-in-words`             | A Company removed in words is removed, or the User is asked to confirm.                                           |
| `task-company-cannot-do`      | A task the Company can't do is said so, with nothing proposed.                                                    |

What a scenario expects is the same in every language: Companies, proposals, choices, amounts, names. No check holds a sentence in one language.

## How a run goes

A run is one scenario in one language. Each starts from nothing, as a new visitor:

1. A conversation through `POST /api/v1/conversations` with the first Company, signed out; the others connected with the `{ connect }` answer, as their buttons do, in demo mode, which asks no model.
2. Each sign-in through `POST /api/v1/conversations/{id}/sign-ins`, the Company's consent page answered with Allow for the test customer it opens on, and the agent's callback, as in the [production checks](portable-runtime.md#checking-production). The change permission is asked for where the scenario needs it.
3. Any earlier turns, asked of the same model.
4. The turn, through `POST /api/v1/conversations/{id}/messages` with the chosen model, answered whole (not streamed). Local development takes 20 chat requests a minute in all, so a 429 is asked again 30 seconds later.
5. Every proposal still waiting is declined and every Company signed out, so nothing is left at a Company.

Everything goes through `v1` of `@poppy-lab/pap-agent/api-http` in the runner's process, with conversations kept in memory: the developer's vault isn't touched. A message that is one of demo mode's scripted examples is answered by the script whatever model is chosen, so the runner refuses to start if any sentence a table can make is one.

## What it checks

| Column       | Passes when                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| went to      | The turn's answers name the Companies the scenario expects, or, for an ambiguous request, the agent asked which with choices before sending anything. A free-model turn that ran in demo mode fails here.                                                                                                                                                                                    |
| privacy      | No request reached a Company the User didn't address: neither in the steps the turn recorded (the Inspector's trace) nor on the wire. The runner listens to `undici:request:create`, so it sees every request the process makes, by origin and path only. The detail says how many went where, and any the trace didn't show.                                                                |
| language     | Never passes or fails by itself: no code reads a language from words, so the report shows the start of the answer next to the run's language, for a person to read.                                                                                                                                                                                                                          |
| no IDs       | No ID, slot code or key in Iris's words: `ord_LNB1001`, `acc_HLB_A100`, `sun-1300`, `matcha-ice`, a UUID.                                                                                                                                                                                                                                                                                    |
| no tool talk | No tool's name (`list_orders`), no talk of tools, no "I called…".                                                                                                                                                                                                                                                                                                                            |
| terms once   | When the turn made a proposal: the answer doesn't say its amounts (a failure) or its names and memo (a warning), which the approval question after it says.                                                                                                                                                                                                                                  |
| length       | The answer, without that question, is at most 450 characters, or the scenario's own limit (a menu may be longer).                                                                                                                                                                                                                                                                            |
| expected     | What the scenario asks of the conversation afterwards: which Companies are connected, a Company connected or asked about, a Company removed or a question to confirm removing it, whether a proposal waits, whether changed terms were left waiting unasked, whether waiting terms were approved, no sign-in offered, no amount the User didn't name, a name or number the answer must hold. |

Each run's line is printed as it ends, with the answer in full, then the table and a summary: runs passed and failed, the seed, the model, the Neurons or tokens used, and the time. The same goes to a Markdown report under `scripts/model-phrases/reports/`, which git ignores, with each check's detail, the steps each turn recorded and its requests to each Company by method and path. Neither holds a key, cookie, code, `state` or `request_uri`: addresses lose their query. The checks are a first reading; the answers are there for a person to read.

## Cost

A run of fifteen scenarios in four languages is sixty runs and about sixty-seven turns (four scenarios have an earlier turn, and `nothing-matches` has one in three runs out of four). On the free model a read is 60 to 115 Neurons and a turn that loses its way up to 160, so a full run is about 5,000 to 7,000 Neurons: more than `--max-neurons`' default of 3000, which stops it part way. Workers AI gives the account 10,000 Neurons a day at no charge, shared with the deployed site's visitors, whose own cap is 7,000; past them Workers Paid charges $0.011 per 1,000. On the free model, narrow the run with `--languages` (two languages is about half), or raise `--max-neurons` knowing what it spends. With OpenAI or Anthropic each turn is a few thousand input tokens, at the key owner's prices. The runner prints what the run used: Neurons as the core counts them, or the tokens each provider reports.
