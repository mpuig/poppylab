import { taskNavigationIdle } from "./chat-model-policy";
import { ownAnswer, type HeldTurn } from "./chat-turn";
import { connectOfferChoice } from "./company-commands";
import { companyCatalog, type CatalogCompany } from "./company-catalog";
import { languageOf } from "./language";
import { say } from "./lines";
import { localNativeOrigin } from "./local-native-transport";
import { recordOwn } from "./transcript";
import { json, type Reply } from "./web";

/** Present an already resolved local offer, without carrying a request into the connect turn. */
export function nativeOffer(turn: HeldTurn, company: CatalogCompany): Reply {
  const { conversation: run, written } = turn;
  const catalog = companyCatalog();
  const configured = catalog.find((entry) => entry.url === company.url);
  if (
    !configured ||
    !localNativeOrigin(configured.url) ||
    run.connections.length ||
    turn.scope.connection ||
    turn.open ||
    !taskNavigationIdle(run) ||
    !written?.trim() ||
    written !== turn.asked
  )
    return json(
      {
        code: "unsupported_native_turn",
        error: "This local company offer is no longer available.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );

  const { url, name } = configured;
  const text = say(languageOf(run), "offerConnect", { name, goOn: false });
  const offerId = crypto.randomUUID();
  run.asking = { connect: { company: url, name, asked: "", offerId } };
  // The request is visible in the transcript, not kept in model history or for replay.
  recordOwn(run, undefined, written, text, false);
  return ownAnswer(turn, text, [
    connectOfferChoice(run, configured, catalog, offerId),
  ]);
}
