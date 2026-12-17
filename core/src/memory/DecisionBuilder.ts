import path from "node:path";
import { randomUUID } from "node:crypto";

import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { ConfirmedAnswer } from "../models/ConfirmedAnswer.js";
import type { Decision } from "../models/Decision.js";

export class DecisionBuilder {

    build(
        result: GeneratedQuestion,
        selected: ConfirmedAnswer,
        projectRoot: string
    ): Decision {

        const { detection, question } = result;

        const relativeFile = path.relative(
            projectRoot,
            detection.filePath
        );

        if (
            relativeFile === ".." ||
            relativeFile.startsWith(`..${path.sep}`) ||
            path.isAbsolute(relativeFile)
        ) {
            throw new Error(
                "Decision source is outside the project."
            );
        }

        return {
            id: `DEC-${randomUUID()}`,

            category: detection.category,
considerationId: question.considerationId,

            title: question.question,

            reason: selected.reason,

            source: {
                file: relativeFile.split(path.sep).join("/"),
                symbol: detection.symbol,
                fingerprint: "",
                patternId: detection.patternId
            },

            condition: selected.condition,

            consequence: selected.consequence,

            status: selected.intentConfirmed ? "accepted" : "unresolved"
        };
    }
}