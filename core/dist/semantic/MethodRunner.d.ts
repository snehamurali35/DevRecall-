/**
 * Runs a method's recorded syntax tree on example values, inside the sandbox engine. This is how a
 * generated analysis can test a business rule: give the old and the new version the same inputs and
 * compare what they return, throw and call. No project code is executed; it interprets the recorded tree.
 *
 * A value nobody supplied stays a symbol ("order.getOwner()"). When the method must decide on one,
 * the run is undecided and says which value it needs, instead of assuming something.
 * Numbers and texts have their real value. A text is a constant written with its quotes. Values the
 * analyzer hid, or an older decision lacks, are the symbols number1, text1, ... in the order they appear.
 */
export declare const METHOD_RUNNER: string;
