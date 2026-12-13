import type { Metadata } from "next";
import { AudioLines, LockKeyhole } from "lucide-react";
import { SITE_NAME, pageMetadata } from "@/lib/site";
import { SiteBar, SiteFoot } from "../site-chrome";
import { ConversationLab } from "./conversation-lab";
import "../site.css";
import styles from "./conversation-lab.module.css";

export const metadata: Metadata = pageMetadata({
  title: `Conversation Lab · ${SITE_NAME}`,
  description:
    "Record or replay a speech clip, compare two turn-taking policies, and inspect timing from Poppy Voice.",
  path: "/conversation-lab",
});

export default function ConversationLabPage() {
  return (
    <div className="site">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <SiteBar />
      <main id="main" className={styles.lab}>
        <header className={styles.hero}>
          <div>
            <p className={styles.eyebrow}>Poppy Lab / Voice experiments</p>
            <h1>Conversation Lab</h1>
            <p className={styles.lead}>
              When should an assistant speak, and when should it wait? Use the
              same audio to compare two approaches to taking turns.
            </p>
          </div>
          <div className={styles.heroArt}>
            <AudioLines size={96} strokeWidth={1} aria-hidden="true" />
            <span>
              <LockKeyhole size={14} aria-hidden="true" /> Local to this tab
            </span>
          </div>
        </header>
        <ConversationLab />
      </main>
      <SiteFoot />
    </div>
  );
}
