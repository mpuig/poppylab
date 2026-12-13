---
title: Talking to Iris: a voice client for Poppy Lab
subtitle: Building a full-duplex voice app strictly over /api/v1, sharing passkeys across subdomains, and where voice approvals still fall short.
date: 2026-12-13
tags: [voice, api, passkeys, operations, personal-agent-protocol]
learn: /learn/agent-api
---

Until now, every Poppy Lab client lived inside the playground browser tab. I wanted to know whether the `/api/v1` agent API holds up for an independent app, with no shared cookies, no server-side shortcuts, and a completely different way of talking. So I built [Poppy Voice](https://voice.poppylab.dev), a hands-free voice client for Iris.

It runs as its own Cloudflare Worker on `voice.poppylab.dev`, talks to `poppylab.dev/api/v1` strictly as an outside client, and pairs full-duplex voice with the same passkey identity, company sign-ins, and Operations v3 proposals as the playground.

![Poppy Voice landing screen showing the Poppy Voice header, About this site link, and the passkey sign-in card to talk to Iris.](../../public/posts/talking-to-poppy-voice-client/voice-demo.png "Poppy Voice: an external /api/v1 voice client sharing your Poppy Lab passkey.")

## An outside `/api/v1` client, not a privileged tab

Poppy Voice never forwards browser cookies or origin headers to Poppy Lab. It signs in the way a native mobile or desktop client would:

- **One passkey across subdomains:** `poppylab.dev` is the WebAuthn Relying Party, and adding `https://voice.poppylab.dev` to `PAP_PASSKEY_ORIGINS` lets you create a passkey, or sign in with the one you already use on Poppy Lab, right from `voice.poppylab.dev`.
- **Rotating device sessions:** once you're signed in, the client holds short-lived Bearer tokens and refreshes them with one shared request, however many calls need it, plus a background `/events` stream that keeps sign-ins and proposals in sync; the app saves a receipt when a proposal succeeds.
- **Replies meant to be heard:** requests to Iris carry an opt-in `Poppy-Voice: 1` header, so Iris answers in short spoken sentences instead of Markdown tables.

## Why full-duplex WebRTC beat STT + TTS

My first prototype stitched together separate speech-to-text, chat, and text-to-speech calls. It worked on paper, but in a real conversation it felt brittle: turn-taking stalled whenever someone paused mid-sentence, echo leaked back into the microphone, and interrupting Iris took awkward button clicks.

Moving to full-duplex WebRTC (`gpt-realtime` with semantic VAD and the browser's echo cancellation) fixed the feel right away. The realtime voice layer handles listening, speaking, and barge-in, while every real company lookup or change still goes through Iris over `/api/v1`, one call at a time through a queue (`ask_poppy_agent`), alongside [Poppy Services Search](https://search.poppylab.dev) for finding new companies.

## The hard part of voice: approvals

Voice makes reading a balance or searching for a flight effortless. It also makes **approving changes** much trickier.

In the playground, you read the exact server-computed terms of an Operations v3 proposal and click **Approve**, or you answer Iris's question in your own words and Iris's own code takes that answer only for the question it asked. In a voice conversation, a casual _"yeah, sounds good"_ or a misheard remark in the background shouldn't be enough to confirm a bank transfer or a paid flight upgrade.

Here's what Poppy Voice does today:

1. **The card is in the transcript:** whenever a company returns an `approval_required` proposal, the exact terms show up as a card in the live transcript, alongside the collapsible tool trace, with **Approve** and **Decline** buttons you can tap yourself. If an approval's outcome is unknown, the card offers Retry, Confirm done or Not done instead.
2. **The voice model asks first:** the realtime voice model (it speaks as Iris, but it isn't Iris's agent code) reads out the key terms and the total, asks you to confirm, and only then calls `decide_proposal`. That counts the same as tapping **Approve**: the company even records it as a tap by the user. The rule lives in the voice model's instructions, not in code.
3. **An optional second check:** in Settings, you can turn on a guardrail from TypeSafe AI (Jev), with your own key, that scores whether your last spoken words clearly approve that exact proposal before the approval goes through. It's off by default, and if Jev can't be reached or returns an error, the approval goes ahead.

That's weaker than the playground, and I'd rather say so. Earlier in this series I wrote that nothing a model writes counts as the user's approval; in Poppy Voice, a speech model's judgment does. Two ways to close the gap would be passing your own transcribed words to Iris, so its code reads them like a typed answer, or requiring a tap on the card for anything that moves money.

## Bring your own key, on Cloudflare Workers

`voice.poppylab.dev` is a stateless Hono app with Workers Static Assets: no database, no server-side OpenAI key on the public deployment, and no server selector to confuse first-time visitors. Sign in with your Poppy Lab passkey, add your OpenAI API key in Settings, choose English or Spanish, and talk to Iris hands-free.

If you want to try it with the five fictional companies, or search for live PAP 1.0 and UCP stores through [Poppy Services Search](https://search.poppylab.dev), open [voice.poppylab.dev](https://voice.poppylab.dev).
