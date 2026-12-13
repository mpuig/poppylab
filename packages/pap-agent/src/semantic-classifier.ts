export type SemanticQuestion =
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string };

export type SemanticAnswer =
  | { type: "choice"; choice: string; confidence: number }
  | { type: "score"; score: number };

/** Scores and confidence are in [0, 1]. Missing answers defer the decision. */
export interface SemanticClassifier {
  classify(input: {
    state: unknown;
    questions: Record<string, SemanticQuestion>;
    signal: AbortSignal;
  }): Promise<Partial<Record<string, SemanticAnswer>> | undefined>;
}
