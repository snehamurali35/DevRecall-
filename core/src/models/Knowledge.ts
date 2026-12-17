export interface Consideration {
    id: string;
    concern: string;
    guidance: string[];
}

export interface PatternKnowledge {
    patternId: string;
    description: string;
    considerations: Consideration[];
}

export interface KnowledgeCategory {
    categoryId: string;
    categoryName: string;
    description: string;
    patterns: PatternKnowledge[];
}

export interface MatchedPatternKnowledge
    extends PatternKnowledge {

    categoryId: string;
    categoryName: string;
}