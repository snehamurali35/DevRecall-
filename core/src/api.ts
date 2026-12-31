export { AnalyzerClient } from "./analyzer/AnalyzerClient.js";
export { KnowledgeLoader } from "./knowledge/KnowledgeLoader.js";
export { QuestionGenerator } from "./ai/QuestionGenerator.js";
export { AIProviderFactory } from "./ai/AIProviderFactory.js";

export type { GeneratedQuestion } from "./ai/QuestionGenerator.js";
export type { Question } from "./ai/ResponseValidator.js";

export { DecisionBuilder, notInCodeYet } from "./memory/DecisionBuilder.js";
export { linkDependencies } from "./semantic/DecisionScope.js";
export { DecisionStore } from "./memory/DecisionStore.js";
export { addRecordedValues } from "./memory/ValueBackfill.js";

export type {
    Decision,
    DecisionMemory
} from "./models/Decision.js";
export type { RawAnswer } from "./ai/RawResponseSchema.js";
export type { ConfirmedAnswer } from "./models/ConfirmedAnswer.js";
export type { SupportedCheck } from "./ai/ResponseValidator.js";
export type { Condition, DecisionStatus } from "./models/Decision.js";
export type { AnalysisResult } from "./models/Analysis.js";
export { DecisionValidator } from "./memory/DecisionValidator.js";
export type { ConditionEvaluation, DecisionEvaluation } from "./memory/DecisionValidator.js";
export type {
    AnalyzerOutput,
    VerificationResult
} from "./models/Analysis.js";

export { describeCondition } from "./memory/MonitoringCondition.js";
export type { MethodFacts, SourceFacts } from "./models/Analysis.js";

export { DiscoveryService } from "./discovery/DiscoveryService.js";
export { ReviewService } from "./discovery/ReviewService.js";
export { discoveryEligible, discoveryFingerprint, isQuestionCurrent, isQuestionReviewed, reviewSignature, summarizeDiscoveryFeedback } from "./discovery/DiscoveryEvidence.js";
export { topicOf, type LogicDecision } from "./discovery/SpecificQuestions.js";

export { SemanticReviewService, partitionSemanticReviews } from "./semantic/SemanticReviewService.js";
export type { SemanticReviewResult, SemanticBatchOutcome } from "./semantic/SemanticReviewService.js";
export { setAnalysisWorker } from "./semantic/AnalysisSandbox.js";
export { AnalysisToolbox, TOOLBOX_FILE, codeHash } from "./semantic/AnalysisToolbox.js";
export type { AnalysisNeed, AnalysisProposal, AnalysisTest } from "./semantic/AnalysisToolbox.js";
export type { FollowUpCheck, FollowUpOptions, FollowUpStep } from "./semantic/FollowUpInvestigation.js";
export { accessChanged, linkedOnly, outsideTheChange, planSemanticReviews, reviewedMethod, semanticDecisionKey } from "./semantic/SemanticEvidence.js";
export { fileFingerprint } from "./analyzer/AnalyzerClient.js";

export { DependencyIndex, eligibleDecision } from "./dependencies/DependencyIndex.js";
export { planDependencyReviews } from "./dependencies/DependencyReview.js";
export type { DecisionDependency } from "./models/Decision.js";
export { locateHistoricalMethod } from "./semantic/HistoricalLocation.js";
export type { HistoricalLocation } from "./semantic/HistoricalLocation.js";
export type { SemanticReviewJob } from "./semantic/SemanticEvidence.js";
export { AgenticDiscoveryService } from "./discovery/agent/AgenticDiscoveryService.js";
export type { AgenticOptions, AgentStep } from "./discovery/agent/AgenticDiscoveryService.js";
export { investigatedSources, dependenciesFromInvestigation, mergeDependencies, isInvestigatedDependency } from "./discovery/Provenance.js";
export type { InvestigatedSource } from "./discovery/Provenance.js";
export type { InvestigationContext } from "./discovery/DiscoveryEvidence.js";
export type { ProbeOptions, ProbeStep } from "./discovery/MethodProbe.js";
export { proposeIntents, changedDecision } from "./discovery/ChangedIntent.js";
export type { NewIntent } from "./discovery/ChangedIntent.js";
export { changedLines, checkedQuestions, reviewChecks } from "./discovery/CheckedReview.js";
export type { CheckOutcome } from "./discovery/CheckedReview.js";
export type { SavedCheck } from "./discovery/CodeChecks.js";
