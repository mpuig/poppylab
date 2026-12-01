/**
 * The common words of the four languages, for one use only: a word of the
 * User's message that is one of them is never a slip of a Company's name
 * (`company-names.ts`'s `slipIn`, from `routing.ts`). Nothing reads the
 * User's language or meaning from them: the reading call does that
 * (`message-reading.ts`). This list goes once routing reads a Company by
 * its exact name only, and `slipIn` with it.
 *
 * Plain data and no I/O.
 */
import { LANGUAGES, type Language } from "./language";

const words = (list: string) => list.trim().split(/\s+/);

const WORDS: Record<Language, readonly string[]> = {
  en: words(`
    the and is are my me you your what whats show please yes yeah can could
    would of for with i it do does how when where which want this that from
    sign approve decline thanks thank hello hi move change order orders
    balance bill pay much many there have has need not dont go on to in at be
    an a all some any delivery basket plan account money send
    was were will just know keep mind remember note about out less more
    month week today tomorrow yesterday eat food dinner lunch flight flights
    budget spend trying wipe start over talked said told everything
  `),
  es: words(`
    el la los las de del que qué y en es mi mis me por para con un una sí si
    vale cuál cual cuánto cuanto cuándo cuando dónde donde cómo como
    muéstrame muestrame enséñame ensename quiero puedes hola gracias mueve
    cambia pedido pedidos aprueba apruébalo apruebalo rechaza sesión sesion
    saldo cuenta factura está esta hay lo le al pero también tambien ahora
    sigue adelante nada todo tengo cuánta dime ver entrega cesta pagar paga
    dinero transferencia ahorros hazlo claro acuerdo inicia cierra conecta
    conéctate quita porfa favor usted tiene hoy mañana
    cambiar cámbiame cambiame vuelo vuelos comer comida cena cenas mucho
    poco muy más menos este ese eso esto ayer semana necesito gustaría
    puedo hacer haz pon ponme busca buscar apunta acuérdate acuerdate
    recuerda olvida borra gastar presupuesto hemos tienes tenemos todos son te mes
    todas
  `),
  ca: words(`
    el la els les de del que què i a en és meu meva meus meves per amb un una
    sí d'acord vull puc pots mostra'm mostra ensenya'm quin quina quins quant
    quanta quan on com comanda comandes hola gràcies gracies aprova rebutja
    entra compte saldo factura ara també tambe però pero endavant res tot
    això aixo aquest aquesta tinc digues veure lliurament cistella pagar paga
    diners transferència transferencia estalvis fes-ho sessió sessio tanca
    connecta treu continua segueix avui demà dema hi ho l' m' d'
    canviar canvia vol vols menjar sopar sopars molt poc més menys ahir
    setmana necessito voldria fer estic sóc són perquè doncs jo nosaltres
    recorda oblida esborra apunta gastar pressupost explicat parlat t'he al
    tens té tenim tots totes comptes sisplau et vaig
  `),
  fr: words(`
    le la les de des du que et est mon ma mes je tu vous votre vos pour avec
    un une oui non d'accord quel quelle quels combien quand où comment
    montre-moi montre montrez-moi veux peux pouvez bonjour salut merci
    commande commandes approuve refuse connecte-moi compte solde facture
    maintenant aussi mais vas-y allez-y rien ce cette c'est j'ai j' l' qu' n'
    ai suis sur livraison panier payer paie argent virement épargne epargne
    s'il plaît plait continue retire aujourd'hui demain très pas ne à toi
    moi connecte connecte-toi d'
    vol vols changer manger dîner dîners beaucoup peu moins hier semaine
    mois besoin voudrais faire fais nous il elle dans chez quoi pourquoi
    dépenser retiens rappelle souviens oublie efface mémoire qu'on s'est
    tous toutes comptes
  `),
};

const withoutAccents = (word: string) =>
  word.normalize("NFKD").replace(/[̀-ͯ]/g, "");

const EXACT = new Set(LANGUAGES.flatMap((language) => WORDS[language]));
const BARE = new Set([...EXACT].map(withoutAccents));

/**
 * Whether a word is one of the common words of the four languages: never
 * a slip of a Company's name (`slipIn`).
 */
export const commonWord = (word: string) => {
  const lower = word.toLowerCase();
  return EXACT.has(lower) || BARE.has(withoutAccents(lower));
};
