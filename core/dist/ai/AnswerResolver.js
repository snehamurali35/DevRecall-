export class AnswerResolver {
    resolve(rawQuestion, knowledge) {
        const category = knowledge.find(pattern => pattern.categoryId === rawQuestion.category &&
            pattern.considerations.some(item => item.id === rawQuestion.considerationId));
        if (!category) {
            throw new Error(`Unknown category or consideration: ${rawQuestion.considerationId}`);
        }
        const consideration = category.considerations.find(item => item.id === rawQuestion.considerationId);
        if (!consideration) {
            throw new Error(`Unknown consideration: ${rawQuestion.considerationId}`);
        }
        const seenAnswers = new Set();
        const options = rawQuestion.options.map(rawAnswer => {
            if (seenAnswers.has(rawAnswer.answerId)) {
                throw new Error(`Duplicate answer: ${rawAnswer.answerId}`);
            }
            seenAnswers.add(rawAnswer.answerId);
            const definition = consideration.possibleAnswers.find(answer => answer.id === rawAnswer.answerId);
            if (!definition) {
                throw new Error(`Unsupported answer: ${rawAnswer.answerId}`);
            }
            return {
                answerId: definition.id,
                label: rawAnswer.label,
                reason: rawAnswer.reason,
                consequence: rawAnswer.consequence,
                meaning: definition.meaning,
                disposition: definition.disposition,
                condition: definition.condition
            };
        });
        // Ensure the AI has not omitted valid choices.
        for (const definition of consideration.possibleAnswers) {
            if (!seenAnswers.has(definition.id)) {
                throw new Error(`Missing answer: ${definition.id}`);
            }
        }
        return {
            category: rawQuestion.category,
            considerationId: rawQuestion.considerationId,
            question: rawQuestion.question,
            explanation: rawQuestion.explanation,
            options
        };
    }
}
