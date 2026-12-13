---
title: When Iris should wait: running Jev in parallel
subtitle: I gave Iris a second opinion on when to speak. Then I timed the silence it added to a conversation.
date: 2026-12-14
tags: [voice, approvals, operations, personal-agent-protocol]
learn: /learn/operations
---

_“Yes, but before paying…”_

I left 2.4 seconds of silence there. Long enough, I thought, for [Iris](https://poppylab.dev/posts/talking-to-poppy-voice-client) to jump in and cut me off.

_“…how much will I have left in my account?”_

OpenAI Realtime waited for the whole question. So did Realtime with Jev, the System One model I'd added to help Iris decide whether I was finished. The difference came **after** the question. In my first English replay, the first audio packet came back after 1,068 milliseconds with Realtime alone. With Jev it took 2,108.

I'd spent a fair amount of time finding a fast model to answer a small question. Then I'd put it in exactly the wrong place.

## Why I wanted Jev in the first place

I started with a made-up proposal for the [Fernwick electricity bill](https://poppylab.dev/posts/one-agent-two-companies): pay $84 from checking now. I sent seven Spanish transcripts through the Poppy Voice server. I've translated them into English here.

For each transcript I asked TypeSafe AI's Jev two questions. Given the words and the language, _have I finished my thought?_ Given the words and the proposal, _did I tell you to pay this exact bill?_ Each answer came back as a score between zero and one.

![Finishing the balance question raises the completion score from 0.12 to 0.91 while approval stays low. An explicit payment instruction scores 0.94 for completion and 0.97 for approval.](../../public/posts/when-iris-should-wait/jev-scores.png "When I finish asking about my balance, I want an answer, not a payment.")

I like being able to ask those questions separately. When I finish asking about my balance, one score jumps from 0.12 to 0.91. The other barely moves. That's the distinction I want Iris to make.

Then I tried _“Yes, that's what I owe.”_ I was agreeing with the amount. Jev scored it **0.93 for approval**, comfortably above the 0.82 cutoff. I changed the instructions to require an explicit request to act and replayed the same transcripts. That sentence fell to 0.10. _“Yes, pay Fernwick $84 now”_ still scored 0.90. Swap the digits to $48 and it dropped to 0.03.

Those are classifier tests. In Poppy Voice, payments require a tap on the proposal card. The only change I've left eligible for spoken approval is moving a regular delivery day at the hosted Juniper demo for no fee. Even there, a high score can't substitute for the client's checks on the company, terms and fresh confirmation of that revision.

## Where the extra second went

In a [text benchmark](../../../../scripts/conversation/README.md), the richer Jev classifier took a median of 155 milliseconds to judge turn readiness. But by the time I started that clock, I already had the words.

In a live voice session, Realtime's semantic voice activity detector first decides where to end the turn. My sequential version then waits for a final transcript, sends it to Jev, waits for the score and asks Realtime to start generating a reply. If the transcript or score takes too long, the client releases the reply after 1.5 seconds.

I tried a third arrangement. **Let Realtime start answering while Jev checks the transcript. Wait for Jev only if Iris wants to call a tool.**

Suppose Iris is about to check my balance. In parallel mode, she can start talking while that check is in flight. If she requests a tool before the verdict arrives, the client holds the call. An incomplete thought, missing transcript, error or timeout blocks the call. If I start speaking again, the old verdict can't release the interrupted request. A complete turn still has to pass the usual permissions and approval checks.

## Replaying the same question three ways

I generated the two halves of the question with the Samantha and Mónica voices on my Mac, inserted silence between them and streamed the same audio to each configuration. I asked Realtime to reply with just _“OK”_ and gave it no tools. I wanted to time the start of a reply without a bank lookup or a long answer getting in the way.

Here's the second experiment, with all three modes. Times are milliseconds from the scheduled end of the question to the first incoming audio packet. Each row is one run per mode.

| Question   | Pause |  Realtime | Sequential Jev | Parallel Jev |
| ---------- | ----: | --------: | -------------: | -----------: |
| English    | 1.1 s |     2,245 |          2,980 |        2,039 |
| Spanish    | 1.1 s |     1,251 |          2,127 |        1,316 |
| English    | 2.4 s |     1,500 |          1,758 |        1,472 |
| Spanish    | 2.4 s |     1,251 |          1,977 |        1,250 |
| **Median** |       | **1,376** |      **2,052** |    **1,394** |

Parallel mode recovered 658 milliseconds of median wait compared with the sequential version. I wouldn't read much into the 18 milliseconds separating it from Realtime alone. Four pairs are a tiny sample, and you can see how much the same English question varied between experiments.

The most useful numbers were in the [event log](../../../../scripts/audio-ab/parallel.ndjson). In all four parallel runs, Jev finished **211 to 368 milliseconds after the first audio arrived**. It was too late to prevent the first word. And none of the three modes interrupted these clips, so I can't claim the extra check prevented an interruption.

The [replay script](../../../../scripts/audio-ab/README.md) uses a WebSocket and synthetic speech. It doesn't tell me when a person heard sound through a speaker, or how long a real tool call would wait. I tested the tool boundary separately with simulated Realtime events, including a correction arriving while Jev was still thinking.

## Try it with your own pauses

In [Poppy Voice](https://voice.poppylab.dev), open Settings, choose a turn mode and restart voice. Realtime's own detector is still the default. The sequential and parallel Jev modes are experiments. Enable **Voice lab** to collect timings locally, then download the JSON before switching measurement off. It contains no recordings or transcripts.

Open [Conversation Lab](/conversation-lab) to compare those timings. You can also record or import a clip locally and mark where Iris came in too early in the manual A/B test. The page doesn't send your recording to either model. The browser measures Realtime events, so keep those intervals separate from the packet timings above.

My next test would start with a much shorter sentence: _“Yes.”_ Then a pause. Then _“But tomorrow.”_ If Jev only sees my words after Iris has started talking, it can't save me from having to talk over her. It can still help keep the company out of the conversation until I've finished.
