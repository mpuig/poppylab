---
title: Signing in without a redirect: Device Sign-In
subtitle: How an agent with no browser connects to your account, what cross-device phishing looks like, and why a bank turns it off.
date: 2026-12-08
tags: [oauth, security, personal-agent-protocol]
learn: /learn/sign-in
---

Not every personal agent lives inside a web browser tab. Plenty of people talk to an agent from a CLI, a chat app, a voice speaker, or a background process running on a home server. None of those can easily catch an OAuth browser redirect. Such an agent can still send the user a Direct Sign-In link to open on their phone; Device Sign-In is the fallback when even that isn't possible.

PAP 1.0 handles that case in [§4.3](https://personalagentprotocol.org/docs/1.0/spec#device-sign-in) with **Device Sign-In**, which is standard OAuth 2.0 Device Authorization Grant (RFC 8628). You have used the same flow every time you signed in to a TV app by scanning a QR code or typing an eight-character code on your phone. While implementing it across the five fictional companies in Poppy Lab, though, I set one deliberate line in Harborline Bank's configuration: `deviceSignIn: false`.

Understanding why four companies in the lab turn Device Sign-In on and the bank turns it off is a great lens into how PAP 1.0 thinks about real-world phishing risk.

## How Device Sign-In works at Lantern or Juniper

Iris, the lab's own agent, always uses Direct Sign-In; Device Sign-In is for an agent that can't receive a redirect. So suppose Robin Ito uses such an agent and wants to connect to Lantern Noodle Bar ([food-demo.poppylab.dev](https://food-demo.poppylab.dev)).

First, the agent checks Lantern's OAuth authorization server metadata (discovered via `/.well-known/poppy.json`). Lantern advertises `urn:ietf:params:oauth:grant-type:device_code` in `grant_types_supported` and lists a `device_authorization_endpoint` ([spec §3.2](https://personalagentprotocol.org/docs/1.0/spec#oauth-server), [§4.3](https://personalagentprotocol.org/docs/1.0/spec#device-sign-in)).

The agent sends a `POST` to that endpoint with its signed `private_key_jwt` client assertion and the scopes it wants. Lantern replies with three things: a private `device_code` (which the agent keeps secret), a short `user_code`, and a `verification_uri` (plus `verification_uri_complete` for a link or QR code).

Before the agent shows that link to Robin, the spec requires a strict check ([§4.3](https://personalagentprotocol.org/docs/1.0/spec#device-sign-in)): the agent must verify that the link's host belongs to Lantern's issuer host or `organization.domain`, and display both the company's name and domain plus the `user_code` so Robin can confirm it matches. Robin opens the link on their phone, signs in on Lantern's own page (with passkeys or whatever phishing-resistant method Lantern uses), reads the consent page listing every scope, and approves. Meanwhile, the agent polls Lantern's token endpoint at the requested interval, presenting its DPoP key, until Lantern returns the access and refresh tokens.

![Device Sign-In between Robin, an agent that can't receive a redirect, and Lantern Noodle Bar. The agent asks Lantern for a code, with the scopes it needs, and Lantern returns a device_code, a user_code and a verification_uri. The agent checks that the link's host is Lantern's and keeps the device_code to itself, then shows Robin Lantern's name and domain, the link and the code. Robin signs in on Lantern's own page on another device and allows. Meanwhile the agent polls Lantern's token endpoint with the device_code, and Lantern returns the tokens to whoever holds it. Nothing ties the person who allows to the person who started the request, so Harborline Bank turns Device Sign-In off and offers only Direct Sign-In.](../../public/posts/signing-in-without-a-redirect-device-sign-in/device-sign-in.png "The person signs in on another device and the tokens go to whoever holds the device code, which is why a bank can turn this off.")

## Why Harborline Bank turns Device Sign-In off

Device Sign-In is always a cross-device flow, and cross-device OAuth flows have a well-known phishing problem documented in **RFC 10027 (BCP 247)**, which [PAP 1.0 §4.3](https://personalagentprotocol.org/docs/1.0/spec#device-sign-in) requires both sides to follow and [§10.8](https://personalagentprotocol.org/docs/1.0/spec#attacker-started-sign-in) describes.

Here is the attack: whoever started the device request and holds the `device_code` receives the tokens. Neither the company nor the personal agent can tell whether the person who clicked "Allow" on their phone is the same person who started the request. An attacker can start a Device Sign-In, send the link and code to a victim, and if the victim signs in and clicks Allow, the attacker's agent gets valid tokens for the victim's account ([spec §10.8](https://personalagentprotocol.org/docs/1.0/spec#attacker-started-sign-in)). Even a hardware passkey does not stop that attack, because the victim really _is_ signing in on the real company website.

That is why RFC 10027 §6.2.1.5 explicitly advises against using the device authorization grant for sensitive, high-value, or business-critical resources, and why the PAP 1.0 guides call out banks specifically: a company holding high-value accounts can offer only Direct Sign-In, where an agent that takes the redirect only in the browser or app that started it (Iris binds it with a cookie) makes a forwarded link fail.

In Poppy Lab, that maps directly to the sector differences:

- Juniper Market, Lantern Noodle Bar, Northwind Air, and Fernwick Power & Light all offer Direct Sign-In _and_ Device Sign-In, protected by short-lived single-use codes, strict rate limits on wrong guesses, mandatory consent pages on every Device Sign-In (never silently skipped), and DPoP key binding from the first poll onward.
- Harborline Bank sets `deviceSignIn: false` and omits `device_code` from `grant_types_supported`. If an agent wants access to Elena's checking account, she signs in with Direct Sign-In, on Harborline's consent page in a browser.

For a security or product lead, notice what PAP 1.0 does _not_ force you to do: you never have to weaken your authentication bar to support headless or voice agents. You can offer Device Sign-In only for low-risk scopes, refuse it for specific `client_id` values via `unauthorized_client` ([§4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity)), or omit it altogether on high-value accounts.

## What about Mediated Sign-In?

If you have read the PAP 1.0 extensions, you might also notice Mediated Sign-In, where the personal agent collects credentials on the user's behalf. None of the five companies in Poppy Lab implement it, and for good reason: passkeys cannot work with it, and the PAP guides explicitly mark it as transitional and scheduled for retirement on March 17, 2027. If you are starting fresh today, Direct Sign-In first (plus Device Sign-In where your threat model allows it) is the only path worth investing in.

## The obvious objection: doesn't turning off Device Sign-In break voice and CLI agents for banks?

Yes, partly, and that is an honest security tradeoff rather than a missing feature. If a user talks to a voice speaker in their kitchen and wants to connect a bank account, forcing them to finish sign-in in their phone's companion app via a claimed universal link (RFC 8252) adds a step compared to reading out an eight-character code.

For a bank, that extra step is the whole point: a forwarded link fails if the redirect can only land on the user's own signed-in app. What Device Sign-In cannot solve on its own is social engineering: if a scammer convinces someone on the phone to approve a remote sign-in code, short lifetimes and warning text on the consent screen help, but they do not make cross-device phishing impossible. That is why RFC 10027 puts risk assessment first.

[Signing in](https://poppylab.dev/learn/sign-in) shows the lab's Device Sign-In end to end, [Build a Company](https://poppylab.dev/learn/build-a-company) covers it in Milestone 3, and [spec §4.3](https://personalagentprotocol.org/docs/1.0/spec#device-sign-in) lays out the exact RFC 10027 rules.
