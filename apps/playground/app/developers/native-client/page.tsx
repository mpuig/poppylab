import type { Metadata } from "next";
import { EXAMPLES } from "@/lib/api-examples";
import { apiReference } from "@/lib/api-reference";
import { codeBlock } from "@/lib/learn-code";
import { SITE_NAME, pageMetadata } from "@/lib/site";
import { SiteBar, SiteFoot } from "../../site-chrome";
import { ApiNav, Example, REFERENCE } from "../api-parts";
import "../../site.css";
import "../../learn/learn.css";
import "../api.css";

export const metadata: Metadata = pageMetadata({
  title: `Build a native client · Developers · ${SITE_NAME}`,
  description:
    "How an iPhone app signs in to an agent account with a passkey, keeps its session, connects a Company with ASWebAuthenticationSession, approves proposals and follows events over /api/v1.",
  path: "/developers/native-client",
  image: "developers",
});

/** Swift, shown as it is: Learn colours no Swift. */
const swift = (code: string) => (
  <div dangerouslySetInnerHTML={{ __html: codeBlock(code, "swift") }} />
);

export default function NativeClient() {
  const { document } = apiReference();
  const example = (key: keyof typeof EXAMPLES) => (
    <Example document={document} example={EXAMPLES[key]} />
  );
  const ref = (anchor: string, text: string) => (
    <a href={`${REFERENCE}#${anchor}`}>
      <code>{text}</code>
    </a>
  );
  return (
    <div className="site">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <SiteBar current="developers" />
      <main id="main" className="learn">
        <ApiNav current="native-client" />
        <article className="learn-article api-article">
          <h1>Build a native client</h1>
          <p className="lead reading-lead">
            An app signs in to an agent account with a passkey, keeps a session
            of its own, and works in the same conversations as the playground.
            This guide follows an iPhone app; any platform with passkeys and a
            browser sheet of its own works the same way.
          </p>
          <div className="learn-body">
            <p>
              Every request goes to <code>https://poppylab.dev/api/v1</code> and
              sends no <code>Origin</code> header: that is what makes it an
              app&apos;s and not a browser&apos;s. The examples are requests and
              answers in the shapes the API gives, shortened where they show{" "}
              <code>…</code>. The <a href={REFERENCE}>reference</a> has every
              operation and type.
            </p>

            <h2 id="before">Before you start</h2>
            <p>
              The system offers an app passkeys only for a domain that vouches
              for it. The app needs the Associated Domains entitlement{" "}
              <code>webcredentials:poppylab.dev</code>, and the site must serve{" "}
              <code>/.well-known/apple-app-site-association</code> listing the
              app as <code>{"<Team ID>.<bundle ID>"}</code>. poppylab.dev serves
              it for the apps set in the site&apos;s configuration (
              <code>APPLE_APP_IDS</code>); another app has to be added there
              before it can make or use a passkey for poppylab.dev. The requests
              below are the same for any app it lists. While you develop, add{" "}
              <code>?mode=developer</code> to the entitlement (
              <code>webcredentials:poppylab.dev?mode=developer</code>) and turn
              on Associated Domains Development on the device, so iOS reads the
              file from the site rather than Apple&apos;s cache.
            </p>
            <p>
              The relying party is <code>poppylab.dev</code>. The clientDataJSON
              an iOS app sends has the origin <code>https://poppylab.dev</code>,
              which the API expects. Every <code>POST</code> request carries{" "}
              <code>Content-Type: application/json</code> and a JSON object body
              (<code>{"{}"}</code> when the route needs no fields).
            </p>

            <h2 id="create">Create an account</h2>
            <p>
              Ask for the options of a new passkey. <code>label</code> is an
              optional name the person chooses for the account; the account has
              no email, password or name.
            </p>
            {example("accountOptions")}
            <p>
              Pass <code>options.challenge</code> and{" "}
              <code>options.user.id</code>, both base64url, to the platform
              provider, with user verification required:
            </p>
            {swift(`let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
  relyingPartyIdentifier: "poppylab.dev")
let request = provider.createCredentialRegistrationRequest(
  challenge: challenge, name: "Home", userID: userID)
request.userVerificationPreference = .required`)}
            <p>
              Send the result as a RegistrationResponseJSON (<code>id</code>,{" "}
              <code>rawId</code>, <code>type</code>,{" "}
              <code>response.clientDataJSON</code>,{" "}
              <code>response.attestationObject</code>,{" "}
              <code>response.transports</code>) with the <code>ceremony</code>,
              within five minutes and once. <code>device</code> names the device
              in its own words. The answer is the account and the device&apos;s
              tokens: keep them in the Keychain.
            </p>
            {example("createAccount")}

            <h2 id="sign-in">Sign in on another device</h2>
            <p>
              Ask for sign-in options and pass the challenge to{" "}
              <code>createCredentialAssertionRequest(challenge:)</code> with no
              allowed credentials, so the system offers every passkey for the
              site and no username is needed.
            </p>
            {example("signInOptions")}
            <p>
              Send the AuthenticationResponseJSON (
              <code>response.clientDataJSON</code>,{" "}
              <code>response.authenticatorData</code>,{" "}
              <code>response.signature</code>, <code>response.userHandle</code>
              ). The user handle is the account&apos;s ID. An answer that proves
              no account is refused with <code>passkey_not_verified</code>,
              whatever the reason.
            </p>
            {example("signIn")}

            <h2 id="session">Keep the session</h2>
            <p>
              Send <code>Authorization: Bearer</code> with the access token on
              every request. It lasts 15 minutes. Before{" "}
              <code>accessTokenExpiresAt</code>, or when a request is refused
              with <code>invalid_token</code>, exchange the refresh token for a
              new pair and keep both. Refresh one request at a time: a refresh
              token works once.
            </p>
            {example("refreshSession")}
            <p>
              A refresh token sent a second time ends the whole session, on this
              device and wherever a copy of it is. On{" "}
              <code>session_revoked</code>, sign in again with the passkey.
            </p>
            {example("refreshReused")}
            <p>
              A session unused for 30 days ends, and every session ends after a
              year. An account keeps at most 25: signing in on one more device
              ends the one used least recently.
            </p>

            <h2 id="passkeys">Add or remove a passkey</h2>
            <p>
              A person adds a passkey for another device, and removes the one on
              a device they lost. Either change needs a step-up first: the
              person proves, with a passkey already on the account, that they
              are there now. A session alone, a copied token say, can&apos;t add
              a passkey of its own or remove theirs. Asking for a link code for
              a channel needs one too. Ask for step-up options, naming the
              operation, and for a removal the passkey:
            </p>
            {example("stepUpOptions")}
            <p>
              Pass the challenge to{" "}
              <code>createCredentialAssertionRequest(challenge:)</code> with the
              account&apos;s passkeys as its allowed credentials, so the system
              offers only those: decode each{" "}
              <code>options.allowCredentials[].id</code> from base64url into an{" "}
              <code>ASAuthorizationPlatformPublicKeyCredentialDescriptor</code>.
              Require user verification.
            </p>
            {swift(`extension Data {
  /// base64url without padding, as WebAuthn sends it.
  init?(base64URL text: String) {
    var b64 = text.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    b64 += String(repeating: "=", count: (4 - b64.count % 4) % 4)
    self.init(base64Encoded: b64)
  }
}

let request = provider.createCredentialAssertionRequest(challenge: challenge)
request.allowedCredentials = options.allowCredentials.compactMap { credential in
  Data(base64URL: credential.id).map {
    ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0)
  }
}
request.userVerificationPreference = .required`)}
            <p>
              Send the AuthenticationResponseJSON with the <code>ceremony</code>
              , from the same session, within five minutes and once. The answer
              is a grant for that one operation.
            </p>
            {example("stepUp")}
            <p>
              Send the grant in the <code>Poppy-Step-Up</code> header with the
              operation, within two minutes. It works once, for this session and
              this operation, and for a removal this passkey. To add a passkey,
              ask for its options with the grant, create it with{" "}
              <code>createCredentialRegistrationRequest</code> as when the
              account was created, and send it to{" "}
              {ref("addPasskey", "POST /account/passkeys")} from the same
              session.
            </p>
            {example("passkeyOptions")}
            <p>
              Without a grant, the request is refused with 403{" "}
              <code>step_up_required</code>; with one that was used, ran out or
              was for something else, with <code>step_up_invalid</code>. Step up
              again and retry.
            </p>
            {example("stepUpRequired")}
            {example("removePasskey")}
            <p>
              A passkey removed ends every session it started at once: the lost
              device&apos;s requests and refreshes are refused from that request
              on, with <code>invalid_token</code> or{" "}
              <code>session_revoked</code>, its event streams end, and its
              sign-in links and link codes stop working. A session whose passkey
              is removed while its own request is under way changes nothing (401{" "}
              <code>session_revoked</code>). Removing it again needs no step-up,
              finishes any cleanup left over, and answers 404{" "}
              <code>passkey_not_found</code>. The last passkey can&apos;t be
              removed (409 <code>last_passkey</code>).
            </p>
            <p>
              A link code for a channel, a messaging app say, is asked for the
              same way: a step-up with{" "}
              <code>{'{ "operation": "createLinkCode" }'}</code>, then the grant
              with the request. The code works once, for five minutes, and only
              while this device stays signed in.
            </p>
            {example("stepUpLinkCode")}
            {example("createLinkCode")}

            <h2 id="talk">Start a conversation</h2>
            <p>
              A conversation starts empty or with one Company, named by its
              origin, connected signed out. It belongs to the account, so the
              playground in a browser signed in to it shows the same one. An
              account has at most five conversations running: starting another
              ends the oldest one that isn&apos;t answering a request, which
              stays readable. When every one is answering a request, nothing is
              started or ended and the answer is 409{" "}
              <code>too_many_conversations</code>.
            </p>
            {example("startConversation")}
            <p>
              Send what the person says. The answer is what the turn added, the
              person&apos;s line first, and the conversation as it is after it.
              Show each message by its <code>from</code>: <code>user</code>,{" "}
              <code>agent</code>, or <code>company</code> for a Company&apos;s
              own words, which are shown as the Company&apos;s and never as the
              agent&apos;s. Without a <code>model</code> a turn runs in demo
              mode, which runs the scripted examples only, by their exact words,
              and answers any other text with its guided reply. A{" "}
              {ref("type-ModelChoice", "model")} of{" "}
              <code>openai-compatible</code> or <code>anthropic</code> carries
              the person&apos;s own key; <code>free</code>, the lab&apos;s free
              model, takes a Cloudflare Turnstile token made on poppylab.dev for
              the action <code>chat</code>, and without a good one the turn runs
              in demo mode and says why. Send the device&apos;s locale as{" "}
              <code>language</code> (
              <code>Locale.current.identifier(.bcp47)</code>,
              &quot;es-ES&quot;): the agent&apos;s own lines use it until the
              conversation has a language of its own, which the agent reads from
              the person&apos;s messages.
            </p>
            {example("sendMessage")}
            <p>
              A message can carry <code>choices</code>. Show each{" "}
              <code>label</code> as a button, and when it is pressed send its{" "}
              <code>answer</code> to {ref("answerChoice", "answers")}, never the
              label as a message. A <code>signin</code> answer starts that
              Company&apos;s sign-in at once: the result carries{" "}
              <code>signIn</code> with a sign-in link, to open as below.
            </p>
            {example("answerChoice")}
            <p>
              With a model selected, the person can also answer the agent&apos;s
              question in words, in any language: send them as a message. The
              conversation&apos;s model reads which of the question&apos;s
              choices they mean, and the agent&apos;s code acts only on a choice
              of the question just asked; any other message drops the question
              and goes on as a message, and a message with a question mark never
              approves. A yes approves only terms the agent&apos;s last message
              asked about. With no such question open, a decline or an approval
              in words decides nothing: the agent shows the terms and asks once.
              When the agent can&apos;t tell, it asks again with the same
              choices, and does nothing yet. With no model, typed words answer
              nothing: show the choices. A voice client sends a spoken answer
              the same way, as text. A yes to a sign-in, in words or with its{" "}
              <code>signin</code> choice, starts it at once: the turn&apos;s
              result carries <code>signIn</code>, the same <code>url</code>,{" "}
              <code>expiresAt</code> and <code>endUrl</code> a sign-in link has,
              to open as below.
            </p>

            <h2 id="voice">Hear the answer as it is written</h2>
            <p>
              A model takes seconds to write a whole answer. Send{" "}
              <code>Accept: text/event-stream</code> with the message, or with
              an answer, and the same request answers each of the agent&apos;s
              sentences as soon as it is written, as a{" "}
              <code>message.delta</code> event: the message&apos;s ID, the
              sentence&apos;s <code>index</code>, its <code>text</code> and its{" "}
              <code>spoken</code> form. The last event is <code>turn</code>,
              with the same result the JSON answer has, in which each of the
              agent&apos;s messages carries as <code>id</code> the ID its
              sentences came under, or <code>error</code> when the turn failed
              after it began.
            </p>
            {example("sendMessageStreamed")}
            <p>
              Set <code>noDecisions: true</code> on a message that must not
              approve or decline a proposal, such as text forwarded by a voice
              model. Omit the field otherwise; <code>false</code> is not
              accepted. This restriction never grants decision authority.
            </p>
            <p>
              A voice client says each sentence&apos;s <code>spoken</code> as it
              arrives, in order, and skips one that is empty (a table row, a
              bare address). The sentences are the whole answer, so it does not
              say the message&apos;s own <code>spoken</code> again when{" "}
              <code>turn</code> comes. Demo mode and the agent&apos;s own lines,
              a question about a proposal say, are there at once: they come as
              sentences too, all together just before <code>turn</code>, so one
              path speaks everything the agent says. A Company&apos;s own words
              are never sentences of the agent&apos;s: they come whole in the
              result, as the Company&apos;s message, to be shown or said as the
              Company&apos;s.
            </p>
            <p>
              Each <code>spoken</code> is in the language of its message, with
              its amounts in words as that language says them (&quot;12.345,00
              USD&quot; is &quot;12.345 dólares&quot;): the agent&apos;s own
              lines in the conversation&apos;s, and the model&apos;s answer in
              the one the agent read the person&apos;s message as. A message in
              another language keeps its amounts as written. Give the
              synthesizer a voice for the conversation&apos;s language. A
              sentence never ends inside a number: an amount, a time or a date
              is said whole.
            </p>
            {swift(`var request = URLRequest(url: messagesURL)
request.httpMethod = "POST"
request.setValue("Bearer \\(accessToken)", forHTTPHeaderField: "Authorization")
request.setValue("application/json", forHTTPHeaderField: "Content-Type")
request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
request.httpBody = try JSONEncoder().encode(message)
let (bytes, response) = try await URLSession.shared.bytes(for: request)
// Refused before anything was said: JSON with its status, as without the header.
guard (response as? HTTPURLResponse)?.mimeType == "text/event-stream" else { … }
for try await line in bytes.lines where line.hasPrefix("data: ") {
  let event = try decoder.decode(TurnEvent.self, from: Data(line.dropFirst(6).utf8))
  switch event {
  case .delta(let sentence) where !sentence.spoken.isEmpty:
    synthesizer.speak(AVSpeechUtterance(string: sentence.spoken))
  case .turn(let result): show(result)  // the same TurnResult as the JSON answer
  case .error(let failure): stopSpeaking(); show(failure.error)
  default: break
  }
}`)}
            <p>
              Validate each streamed <code>message.delta</code> before showing
              or speaking it: each message&apos;s <code>index</code> starts at
              zero and advances by one without changing its <code>own</code>{" "}
              flag. Streamed progress alone is never a receipt; if the stream
              ends before <code>turn</code>, reload the conversation rather than
              replaying the request. A request refused before anything was said,
              because another request holds the conversation say, is answered as
              it would be without the header: its status and an{" "}
              <code>Error</code>. The conversation&apos;s event stream carries
              the agent&apos;s message whole, as <code>message</code>, for the
              account&apos;s other devices; the sentences go only to the request
              that sent it.
            </p>

            <h2 id="company">Connect a Company</h2>
            <p>
              The Companies the deployment offers by name are in{" "}
              {ref("listCompanies", "GET /companies")}, with no sign-in: each
              one&apos;s <code>url</code>, <code>name</code> and{" "}
              <code>area</code>, the kind of task it is for, in the{" "}
              <code>language</code> asked for. The person can name one of them
              in full in a message (&quot;connect with Harborline Bank&quot;),
              or connect it with its <code>connect</code> answer, and connect
              any other Company by its address. A message that only describes
              one, or names it by a shorter name, is asked about first, with
              that answer. A deployment that offers none answers an empty list.
            </p>
            <p>
              The person signs in on the Company&apos;s own page; the agent
              never sees a password. Ask for a sign-in link with the
              Company&apos;s origin and the access it needs, <code>read</code>{" "}
              or <code>write</code>:
            </p>
            {example("startSignIn")}
            <p>
              Open <code>url</code> at once, and only once, in an{" "}
              <code>ASWebAuthenticationSession</code> that comes back to{" "}
              <code>endUrl</code>. Send no header with it: the link needs none.
              It works once, for three minutes, for this account, conversation,
              Company and access. The agent&apos;s page goes straight on to the
              Company&apos;s consent page, which names the agent and says what
              it asks for.
            </p>
            {swift(`let session = ASWebAuthenticationSession(
  url: URL(string: signIn.url)!,
  callback: .https(host: "poppylab.dev", path: "/playground/sign-in/app")
) { callbackURL, error in
  // result=done or result=failed: a hint. Read the conversation for the outcome.
}
session.prefersEphemeralWebBrowserSession = true
session.presentationContextProvider = self
session.start()`)}
            <p>
              The <code>.https</code> callback needs iOS 17.4 or later and the
              same <code>webcredentials:poppylab.dev</code> association as the
              passkeys. An ephemeral session keeps the Company&apos;s cookies
              out of Safari. There is no custom URL scheme: the agent sends the
              browser only to its own fixed address. On earlier iOS, start the
              session with no callback; it ends when the person closes the
              sheet, and the app reads the conversation then.
            </p>
            <p>
              Take <code>result=done</code> or <code>result=failed</code> in the
              callback as a hint, and the outcome from the conversation:{" "}
              <code>signin.completed</code> or <code>signin.failed</code> on the
              events, or a fresh{" "}
              {ref("getConversation", "GET /conversations/{id}")}. The Company
              may already have been signed in before a request for wider access:
              check the granted scopes, <code>consentVersion</code> and current
              offer rather than relying on <code>signedIn</code> alone. A sheet
              closed early leaves the sign-in waiting until it ends with{" "}
              <code>signin.failed</code> after five minutes; asking for a new
              link replaces it.
            </p>
            <p>
              When a request stopped for the sign-in, the agent picks it up once
              it is done. A read goes on by itself: the <code>message</code> on
              the events says so and carries <code>goOn</code>, an answer to
              send to {ref("answerChoice", "answers")} at once. A change waits
              for the person: the message asks, with a <code>resume</code>{" "}
              choice, and the agent sends nothing until they press it or say
              &quot;yes&quot; within 30 minutes of when the request paused. Send{" "}
              <code>Choice.answer</code> (or <code>AgentMessage.goOn</code>)
              back unchanged, including its opaque <code>resumeId</code>; do not
              reconstruct the answer from the Company origin alone. An obsolete
              or mismatched button adds no messages and leaves the current
              question open. The proposal the request brings then waits for the
              person&apos;s approval, as any other does.
            </p>

            <h2 id="proposals">Proposals and decisions</h2>
            <p>
              A change a Company would make comes as a proposal, in the
              conversation&apos;s <code>proposals</code> and as{" "}
              <code>proposal.created</code> on the events. Show its{" "}
              <code>summary</code> as the Company&apos;s words and its exact{" "}
              <code>terms</code>, with an approve and a decline. Nothing is
              performed until the person approves, and an approval covers
              exactly the <code>revision</code> it names.
            </p>
            {example("decideProposal")}
            <p>
              When the Company answers the approval with other terms, nothing is
              performed: the decision is refused with 409{" "}
              <code>terms_changed</code>, and the proposal comes back with a new
              revision, as <code>proposal.replaced</code> on the events, which
              waits for the person again. A decision on a revision that
              isn&apos;t the current one gets the same answer: read the
              conversation again and show the terms as they are. A decision is
              never made twice: on a proposal already decided or answered, it is
              refused with 409 <code>outcome_known</code> and nothing is sent,
              so an app that sends a decision again after losing its answer
              learns how it ended, and must not ask for the change again. Only a
              proposal past its <code>expiresAt</code> is refused with 410{" "}
              <code>proposal_expired</code>, the one answer that means asking
              for the change again. Once it was performed, the proposal says who
              approved it in <code>approvedBy</code>: the person, or the agent
              on their standing instruction.
            </p>
            <p>
              When an approval was sent and no clear answer came back, its
              outcome is unknown: the proposal&apos;s <code>state</code> is{" "}
              <code>uncertain</code>, and it may have been performed. It stays
              in the inbox, to check. It can&apos;t be approved again or
              declined (409 <code>outcome_unknown</code>), and asking for the
              change again could make it twice. Offer the person the two ways
              out, with the same decision request: <code>retry</code> resends
              that same approval, which the Company performs at most once;{" "}
              <code>settle</code>, with <code>outcome</code> <code>done</code>{" "}
              or <code>not_done</code>, records what they found when they
              checked with the Company, and sends nothing. Submit a settlement
              only after the person explicitly confirms the outcome for that
              revision. A chat message cannot settle it. A settled proposal
              carries <code>userSaid</code>: <code>done</code> leaves it{" "}
              <code>succeeded</code>, <code>not_done</code> <code>expired</code>
              , and on the events either is <code>proposal.updated</code>, never{" "}
              <code>proposal.expired</code>. Either decision on an outcome that
              is already known is refused with 409 <code>outcome_known</code>, a{" "}
              <code>retry</code> with no approval out with 409{" "}
              <code>nothing_to_retry</code>, and a <code>retry</code> the
              Company refused on the same terms with 409{" "}
              <code>approval_not_accepted</code> (reread the conversation for an
              active <code>proposed</code> revision before allowing manual
              review again). On a save failure, an <code>Error</code> may carry{" "}
              <code>dispatchState</code> (<code>not_dispatched</code> means this
              request stopped before approval transport, never a license to
              replay without rereading the exact <code>proposed</code> revision)
              and <code>operationState</code> (what the handler observed, not a
              receipt). Reload on 409 <code>conversation_save_conflict</code> or{" "}
              <code>conversation_read_conflict</code> rather than replaying a
              write or treating an unread list as empty. A proposal with{" "}
              <code>informational: true</code> is read-only evidence (for
              example from a removed connection): show status only, never offer
              approve, decline, retry or settle, and never treat it as a
              receipt, even if that Company is connected again. Use{" "}
              <code>changedAt</code> (Unix milliseconds) when present to order
              receipts; it is a stored change time, not proof of execution. The
              person can also say what they found in a message, &quot;it was
              done&quot; or &quot;it wasn&apos;t done&quot;, while no question
              of the agent&apos;s is open. When more than one outcome is
              unknown, the agent names them and asks which change they checked;
              with a model, their answer in their own words records it. The
              agent keeps 20 proposals for each Company and never drops one
              whose outcome is unknown, so when all 20 are, a turn that brings
              another is refused with 409 <code>proposals_full</code>.
            </p>
            <p>
              A person can set a standing instruction for a Company: a limit up
              to which the agent approves exchanges there itself, for the
              Company account they are signed in with. Read and set them with{" "}
              {ref(
                "getStandingInstructions",
                "GET /conversations/{id}/standing-instructions",
              )}{" "}
              and{" "}
              {ref(
                "putStandingInstruction",
                "PUT /conversations/{id}/standing-instructions",
              )}
              ; setting one needs a sign-in there. After a sign-in that
              isn&apos;t shown to be the same account, an instruction is off
              until the person confirms it with the same limit. The agent makes
              these approvals today only for the conversation open in the
              playground&apos;s page: through the API alone, a proposal waits
              for the person.
            </p>
            <p>
              The agent also asks about each proposal in the conversation, in
              its own words from the terms: a message with an approve and a
              decline among its <code>choices</code>, whose <code>spoken</code>{" "}
              says what the change is and asks &quot;Approve it?&quot;. Pressing
              one, or, with a model selected, answering in words, decides it
              through the same check as the decision request.
            </p>
            <p>
              The agent&apos;s message about new terms names them in its{" "}
              <code>proposals</code>: show the proposal&apos;s card after that
              message, and leave it there once it is decided. For a badge or an
              inbox, list what waits for the person in all their conversations:
              proposals, approvals whose outcome is unknown, sign-ins to finish,
              and the agent&apos;s open questions, each with its conversation to
              open.
            </p>
            {example("listPending")}

            <h2 id="events">Follow the events</h2>
            <p>
              Some things happen after a turn has answered: the sign-in in the
              browser sheet and the question after it, a proposal that runs out,
              another device&apos;s message. Open the event stream while the
              person is in the conversation.
            </p>
            {example("conversationEvents")}
            <p>
              <code>state</code> comes first; every event after it is a change
              to it, and applied in order they give what{" "}
              {ref("getConversation", "GET /conversations/{id}")} returns. The
              stream closes after five minutes or when the conversation ends:
              open it again and start from the new <code>state</code>. It ends
              with <code>session.ended</code> when the device&apos;s sign-in
              does: refresh and open it again on <code>invalid_token</code>,
              sign in again on <code>session_revoked</code>. An account keeps at
              most ten streams open on all its devices. Every event type is in
              the <a href={`${REFERENCE}#event-types`}>reference</a>.
            </p>

            <h2 id="sign-out">Sign out</h2>
            <p>
              Signing out ends this device&apos;s session only; the
              account&apos;s other devices stay signed in. Remove the tokens
              from the Keychain.
            </p>
            {example("signOut")}

            <h2 id="changes">Changes</h2>
            <p>
              December 2026: <code>resume</code> answers and <code>goOn</code>{" "}
              continuations now carry an opaque <code>resumeId</code> bound to
              the waiting request; preserve it unchanged when sending{" "}
              {ref("answerChoice", "answerChoice")}. <code>Proposal</code> gains{" "}
              <code>changedAt</code> (stored change time in Unix milliseconds)
              and <code>informational</code> (non-actionable evidence, never a
              decision target or receipt). <code>Error</code> may carry{" "}
              <code>dispatchState</code> and <code>operationState</code>;
              storage and retry conflicts report 409{" "}
              <code>approval_not_accepted</code>,{" "}
              <code>conversation_read_conflict</code> and{" "}
              <code>conversation_save_conflict</code>. A mismatched{" "}
              <code>company</code> or <code>together</code> choice against a
              pending question is refused with 400 <code>invalid_answer</code>{" "}
              without consuming the question.
            </p>
            <p>
              1 December 2026, later: an answer typed to the agent&apos;s
              question is read by the conversation&apos;s model, in the one
              reading of the message each turn already makes, and no longer by
              fixed words. The agent acts only on an option of the question that
              is open: an approval at the revision the question named, never
              from a message with a question mark, and never with a request
              besides, which keeps the terms waiting, asks the request, and then
              asks about the terms again. One of several proposals the question
              named is never decided on words at once: the agent asks about it
              alone first. A sign-out or a removal that asks for more is not
              done: the rest is asked, then the question again. When the reading
              gives no answer in time, or one the agent can&apos;t take, nothing
              is approved, declined, signed out or removed: the agent asks an
              approval, a sign-out or a removal again, with the same{" "}
              <code>choices</code>, and goes on with the message once it is
              answered. With no model, typed words answer no question: the agent
              shows its choices again. A decline typed with no question open is
              asked about once, with a <code>decline</code> and a{" "}
              <code>wait</code> choice. A typed yes to a sign-in still returns{" "}
              <code>signIn</code>. The shapes are unchanged.
            </p>
            <p>
              1 December 2026: demo mode reads no words. A message runs only
              when it has the exact words of one of its scripted examples, and
              then that example&apos;s own plan runs; any other text gets the
              agent&apos;s guided reply, with the examples as{" "}
              <code>message</code> choices, and nothing is sent to any Company,
              also when the message names a <code>company</code>. The guided
              reply is in the conversation&apos;s language. A demo answer from a
              Company can carry <code>choices</code> too: the examples to try
              next, or the answers to a question it asks (which flight a bag
              goes on, who to pay). A <code>message</code> answer can now carry{" "}
              <code>company</code>, the origin of the Company it runs at: the
              follow-ups carry the Company whose answer offered them, and the
              guided reply&apos;s carry their own when it is connected. Send
              each back as it came. An example sent as an answer no longer sets
              the conversation&apos;s language.
              {ref("sendMessage", "sendMessage")} and{" "}
              {ref("answerChoice", "answerChoice")} take an optional{" "}
              <code>language</code>, the device&apos;s locale. It is a hint for
              the agent&apos;s own lines while the conversation has no language
              yet, kept apart from the language read from the person&apos;s
              words, and never a reason to refuse the request: a value it
              can&apos;t use is ignored. With a model selected, each typed
              message is now read once by that model before the turn, for its
              language and for a few things the agent does itself: forgetting
              what came before, trying a failed request again, an outcome the
              person asks or reports, a plain thanks. A message that asks to
              forget is no longer recognised by its words with no model: with no
              model, nothing is forgotten. Typed outcome reports no longer
              settle approvals: use the card&apos;s buttons or an explicit{" "}
              {ref("decideProposal", "decideProposal")} settlement. A model
              answer&apos;s <code>spoken</code> keeps amounts as written when
              the message is in a language other than English, Spanish, Catalan
              or French. The shapes are otherwise unchanged.
            </p>
            <p>
              30 November 2026, newest: the agent no longer declines a proposal
              because a model read the person&apos;s message as wanting that. It
              declines one only in place of new terms for the same change,
              proposed in the same turn (&quot;no, better 25&quot;), and only
              that decline carries <code>declinedBy</code>. Otherwise the
              proposal waits, and the agent&apos;s message asks whether to
              withdraw it, with two choices: <code>decline</code> and the new
              answer kind <code>{"{ wait: ProposalRef }"}</code>, which leaves
              it waiting. Send either back as it came. A typed &quot;yes&quot;
              declines it, &quot;no&quot; keeps it, and any other message leaves
              it waiting.
            </p>
            <p>
              30 November 2026, latest: a message that only asks whether one
              change the User asked for went through (&quot;did it go
              through?&quot;) can be answered by the agent from its own record
              of that proposal, with no model and no Company asked. The answer
              is an <code>agent</code> message with the Company and no{" "}
              <code>steps</code> or <code>data</code>: the change&apos;s state
              as the proposal gives it, who decided, and, for one that was made,
              what the approved terms changed, before and after. A message that
              reports an outcome, or asks anything else, is answered as before.
              The shapes are unchanged.
            </p>
            <p>
              30 November 2026, later still: a long conversation keeps what the
              User said early on. Once its earlier messages no longer go to the
              model word for word, the agent keeps a summary of them, written by
              the conversation&apos;s own model, and the conversation&apos;s
              state has <code>summary</code> (<code>text</code>, at most 3,000
              characters, <code>through</code>, how many of the User&apos;s
              requests it was written from, and <code>at</code>), absent until
              there is one. Show it where the User can see what the agent
              remembers. It may be incomplete and never says whether a change
              was made: the proposals do. A message that says to forget what
              came before (&quot;forget everything before&quot;, &quot;olvida lo
              anterior&quot;) clears it, with no model asked, and drops a
              request that waited to go on; the messages, proposals and standing
              instructions stay. A change of it with no message of its own comes
              as <code>messages.replaced</code>.
            </p>
            <p>
              30 November 2026, later: a typed approval with no question of the
              agent&apos;s open, such as &quot;approve it&quot; or a
              &quot;yes&quot; after the person spoke of something else, no
              longer approves terms shown earlier: the agent shows them and asks
              once, with their choices, and a yes to that approves. The agent
              can also decline terms the person&apos;s words no longer want
              (&quot;only two pieces&quot; to two portions of six), as a decline
              of yours would: <code>proposal.updated</code>, state{" "}
              <code>declined</code>, with <code>declinedBy</code>{" "}
              <code>{'{ decider: "agent" }'}</code>, which a decline of the
              person&apos;s own never has.{" "}
              {ref("decideProposal", "decideProposal")} and an{" "}
              <code>approve</code> choice are unchanged.
            </p>
            <p>
              30 November 2026: when a Company stops taking the sign-in during a
              turn (revoked, expired, or asked for again), the message is
              answered 200, no longer 401 <code>account_unavailable</code>: the
              agent&apos;s last message asks to sign in again, with a{" "}
              <code>signin</code> choice, and the request waits to go on once
              the User has. The result has <code>replaced</code>, the
              Company&apos;s <code>accessLost</code>, and the inbox lists that
              ask once. A <code>signin</code> answer can carry{" "}
              <code>scopes</code>, the exact permissions the sign-in asks for
              (at most 16); send it back as it came. The inbox says what kind of
              consent a sign-in ask is for: more access to read, change
              permission, a sign-in, or a sign-in again. A proposal can carry{" "}
              <code>labels</code>, the Company&apos;s own names for fields of
              its <code>terms</code>, to label them with where you show the
              terms as the Company&apos;s.
            </p>
            <p>
              29 November 2026, later still:{" "}
              {ref("listCompanies", "GET /companies")} lists the Companies the
              deployment offers by name. Which ones it offers is now the
              deployment&apos;s configuration, and the agent&apos;s own lines
              name them as its own (&quot;I can connect …&quot;) rather than as
              the lab&apos;s. A conversation started with a <code>company</code>{" "}
              that can&apos;t be connected (422 <code>discovery_failed</code>,
              or 409) is no longer kept: it isn&apos;t in the list and takes
              none of the five places. Saving a standing instruction while other
              saves of it keep coming between is answered 409{" "}
              <code>instruction_conflict</code>: nothing was saved, and sending
              it again works.
            </p>
            <p>
              29 November 2026, later: an approval whose outcome is unknown is
              decided with <code>retry</code> or <code>settle</code> (with{" "}
              <code>outcome</code>); approving or declining one is refused with
              409 <code>outcome_unknown</code>, no longer 410{" "}
              <code>proposal_expired</code>, and a retry or settle of a known
              outcome with 409 <code>outcome_known</code>. Approving or
              declining a proposal already decided or answered is refused with
              409 <code>outcome_known</code> too; 410{" "}
              <code>proposal_expired</code> is now only for terms that ran out.
              A retry with no approval out is 409 <code>nothing_to_retry</code>,
              a decision on a revision that isn&apos;t the current one 409{" "}
              <code>terms_changed</code>, and on an unknown proposal 404{" "}
              <code>proposal_not_found</code> (all three were 400). A proposal
              carries <code>approvedBy</code> once performed and{" "}
              <code>userSaid</code> once settled, and a settle as not done is{" "}
              <code>proposal.updated</code> on the events, no longer{" "}
              <code>proposal.expired</code>.
            </p>
            <p>
              29 November 2026: standing instructions are kept by the agent for
              the Company account they were set for, read and set with{" "}
              <code>GET</code> and <code>PUT</code>{" "}
              <code>/conversations/{"{id}"}/standing-instructions</code>.
              Starting a sixth running conversation when none can end is refused
              with 409 <code>too_many_conversations</code>, and a turn with 20
              unknown outcomes at one Company with 409{" "}
              <code>proposals_full</code>. A <code>signin</code> choice, or a
              yes to a sign-in in words, starts it, and the result carries{" "}
              <code>signIn</code>. A new <code>together</code> answer looks at
              another Company too, and the inbox lists the agent&apos;s
              questions whether to connect a Company or look at another one too.
              The events gain <code>messages.changed</code> (earlier messages
              changed in place) and <code>company.updated</code> (a
              Company&apos;s full state), <code>company.added</code> carries the
              full state too, and applied in order the events give what{" "}
              {ref("getConversation", "GET /conversations/{id}")} returns.
            </p>
            <p>
              28 November 2026: a conversation holds up to six Companies. At
              six, connecting another asks which to remove, with a{" "}
              <code>swap</code> answer, and each item of the inbox is in its
              conversation&apos;s language.
            </p>
            <p>
              28 November 2026: adding a passkey, removing one and asking for a
              link code need a step-up. Until an app sends{" "}
              <code>Poppy-Step-Up</code>, they are refused with 403{" "}
              <code>step_up_required</code>. A removed passkey&apos;s sessions
              are refused at once.
            </p>

            <h2 id="coming">What is coming</h2>
            <p>
              The API is <code>v1</code> and still changing until it is frozen.
              One thing a phone needs is not in it yet: push. Events reach an
              app only while its stream is open. A device will register for push
              notifications on its own session, so they stop when the session
              ends. It will be in the document, and on the{" "}
              <a href={REFERENCE}>reference</a>, when it is in the API.
            </p>
          </div>
        </article>
      </main>
      <SiteFoot />
    </div>
  );
}
