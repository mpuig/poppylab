---
title: When Iris should wait: testing Jev in Poppy Voice
subtitle: A pause before paying a bill, three false approvals, and what changed when I gave Iris a System One model.
date: 2026-12-14
tags: [voice, approvals, operations, personal-agent-protocol]
learn: /learn/operations
---

_“Yes, but before paying…”_

I stop for a second. I'm trying to remember whether my rent has come out of my checking account. If Iris starts talking now, I'll have to talk over her.

_“Yes, but before paying, how much will I have left in my account?”_

Now I want an answer straight away. I still haven't told her to pay.

That's where I felt the biggest difference testing a System One model for conversation. When I'm typing, I can take as long as I like before I press Send. Speaking to [Iris](https://poppylab.dev/posts/talking-to-poppy-voice-client), I need her to work out where that button would have been.

## Two questions about the same words

I made up a proposal for the [Fernwick electricity bill](https://poppylab.dev/posts/one-agent-two-companies): pay $84 from checking now. I sent seven Spanish transcripts through the Poppy Voice server. I've translated the examples into English here. For each transcript, I asked TypeSafe AI's Jev two questions. Given the words and the language, _have I finished my thought?_ Given the words and the exact proposal, _did I tell you to go ahead?_

Here's what came back the first time I ran it. The scores run from zero to one.

![Finishing the balance question raises the completion score from 0.12 to 0.91 while approval stays low. An explicit payment instruction scores 0.94 for completion and 0.97 for approval.](../../public/posts/when-iris-should-wait/jev-scores.png "When I finish asking about my balance, I want an answer, not a payment.")

That separation is why I like using Jev here. I don't need a model to write a reply to find out whether it's time to reply. I can ask for a score and let the voice client decide how long to wait. The conversational model still has to understand my question, get the right figures and explain what I'd have left.

Then I tried a sentence that made me change how Poppy Voice works.

## “Yes, that's what I owe.”

I was agreeing with the amount, not asking Iris to pay it. Jev gave it **0.93 for approval**. I tried again and got 0.92. Both cleared the 0.82 cutoff in the optional voice check.

I changed the instructions to require an explicit request to act. Acknowledging the terms or saying yes on its own wouldn't do. Then I replayed the same Spanish transcripts against the updated [server endpoints](../../../../apps/voice-demo/src/server/app.ts). Here are five of the results.

| What I said about the $84 bill | Original approval score | New score |
| ------------------------------ | ----------------------: | --------: |
| Yes, that's what I owe.        |                    0.93 |      0.10 |
| Yes.                           |                    0.95 |      0.07 |
| Yes, but tomorrow.             |                    0.06 |      0.04 |
| Yes, pay Fernwick $48 now.     |                    0.04 |      0.03 |
| Yes, pay Fernwick $84 now.     |                    0.97 |      0.90 |

That last pair is my favorite. Swap two digits and both sentences still sound equally finished. In the second run each scored 0.94 for completeness. Only one matched the bill.

Would I let that 0.90 move money? No. **Poppy Voice now requires a tap on the proposal card for payments.** Those numbers came from testing the classifier directly. The client won't send a payment through on a spoken yes, however high the score.

The one change I've left eligible for voice approval is moving a delivery day at the hosted Juniper demo for no fee. The client checks the company and the structured terms, and needs a fresh, explicit confirmation for that revision. If you've enabled the extra Jev check and it fails, use the card. These are rules in the voice client, not guarantees the protocol makes about every client.

## How fast is fast enough to help?

I built a [small benchmark](../../../../scripts/conversation/README.md) with 17 situations in English and Spanish. I ran the same 34 checkpoints through a generative classifier, the original Jev checks and a version that gives Jev recent context and asks about corrections, interruptions, topic changes and follow-ups together with turn readiness. For approvals I kept the input to the proposal and the latest words.

Here's one live run with GPT-4.1 mini (`2025-04-14`) and Jev (`1.14.0`). Times are median round trips from my machine for the readiness check.

| Classifier                           | Ready to reply |   Median | Approval | Company routing |
| ------------------------------------ | -------------: | -------: | -------: | --------------: |
| GPT-4.1 mini                         |          33/34 | 1,019 ms |    18/18 |           12/14 |
| Original Jev                         |          31/34 |   159 ms |    15/18 |           12/14 |
| Jev with context and stricter checks |          34/34 |   155 ms |    18/18 |           12/14 |

The original check mistook a bare _“Yes”_ for permission twice: once in English and once in Spanish. It also counted the Spanish equivalent of _“That's right, I owe €42”_ as approval. The stricter check caught all three. A bare yes can be a perfectly complete answer and still fall short of what I'd accept for a payment.

The timing is what makes this worth trying in a voice app. Waiting a second for a model to decide whether it should start answering would feel awkward. At 155 milliseconds I can afford to try the check. That's **one classification**, not the time until you hear Iris speak. The benchmark uses synthetic text, and the generative baseline isn't the realtime audio model.

I also got a useful negative result. Company routing stayed at 12 out of 14, including fallback decisions. The richer Jev check recognized only 26 of 34 continuations or non-continuations correctly. I wouldn't let it decide on its own what _“pay it”_ refers to after we've talked about a bill and then a bank balance. In Iris's actual router I send up to three recent company and topic hints instead of the previous conversation. The benchmark tests a richer history than that.

## Try stopping halfway through a sentence

In [Poppy Voice](https://voice.poppylab.dev), enable the experimental Jev turn-end check in Settings. The realtime voice detector still finds a pause. Once it commits the audio, the client checks the transcript. A score of 0.80 or higher releases the reply. If you pick up the sentence again, the client cancels the old check. If the check is unavailable, it falls back to the voice detector, with a maximum wait of 1.5 seconds.

That experiment uses the transcript alone, not the full set of questions from the benchmark. Try _“Yes, but before paying…”_ and leave a short gap before asking about your balance. Then try the whole question in one breath.

The next result I want is how often I have to say _“Wait, let me finish”_ with the check on and off. For that I need recordings with real pauses. A table of transcripts can't tell me.
