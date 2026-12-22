export {
  cacheDiffTesting,
  checkTestingBoundaries,
  diagnoseTesting,
  doctorTesting,
  expandTestingManifest,
  hotspotsTesting,
  planTesting,
  planTestingWithCacheKeys,
  runTesting,
  type TestingBoundariesResult,
  type TestingBoundaryViolation,
  type TestingCacheDiffComponent,
  type TestingCacheDiffEntry,
  type TestingCacheDiffRequest,
  type TestingCacheDiffResult,
  type TestingCacheDiffSide,
  type TestingCacheKeyBreakdown,
  type TestingCacheKeyComponent,
  type TestingCacheKeyEntry,
  type TestingCheckBoundariesRequest,
  type TestingCouplingHotspot,
  type TestingDiagnoseRemediation,
  type TestingDiagnoseRequest,
  type TestingDiagnoseResult,
  type TestingDiagnoseSummary,
  type TestingExpandManifestRequest,
  type TestingFallbackTrap,
  type TestingFileCacheInputs,
  type TestingHotspotFile,
  type TestingHotspotProject,
  type TestingHotspotsRequest,
  type TestingHotspotsResult,
  type TestingHotspotsSummary,
  type TestingOperationRequest,
  type TestingPlanIssue,
  type TestingPlanResult,
  type TestingPlanShard,
  type TestingRemediationSafety,
  type TestingRunResult,
  type TestingTaskCacheInputs,
  type TestingTaskCacheKey,
  type TestingTaskCause,
  type TestingTaskDecision,
  type TestingTaskFileCacheInputs,
  type TestingTaskModuleClosure,
  type TestingTaskOutput,
  type TestingTaskRunResult,
  type TestingTaskShard,
  type TestingUndeclaredRead,
  type TestingWideningCulprit,
} from "./testing-api.js";
export { renderAuditResult, type TestingAuditResult, type TestingAuditTaskFinding } from "./commands/audit.js";
export { renderCacheDiff } from "./commands/cache-diff.js";
export { renderBoundariesResult } from "./commands/check-boundaries.js";
export { renderDiagnosis } from "./commands/diagnose.js";
export { renderDoctorResult } from "./commands/doctor.js";
export { renderHotspots } from "./commands/hotspots.js";
export { listDadTestCommands, runDadTestCli, type DadTestCliIo } from "./dad-test-cli.js";
export {
  defaultTestingManifestFileName,
  parseTestingManifest,
  readTestingManifest,
  serializeTestingManifest,
  type TestingManifest,
  type TestingManifestDepConstraint,
  type TestingManifestFileNarrowing,
  type TestingManifestProject,
  type TestingManifestSqlEdge,
  type TestingManifestSqlSnapshotPattern,
  type TestingManifestTask,
  type TestingManifestTaskBatch,
  type TestingManifestTaskBatchMode,
  type TestingManifestTaskSqlImpact,
  type TestingManifestWorkspaceBoundaries,
  type TestingManifestWorkspaceSql,
} from "./testing-manifest.js";
export { owningProjectForPath, pathIsInside } from "./path-ownership.js";
export { formatIssueLocation, issueScope, issueSeverity } from "./plan-issues.js";
export { writeFilesAtomically } from "./write-files-atomically.js";
export {
  explainPlan,
  reasonTexts,
  renderPlanExplanation,
  type ExplainedIssue,
  type ExplainedTask,
  type ExplanationCause,
  type PlanExplanation,
} from "./explain-plan.js";
export { buildTestingReport, type ReportIssue, type TestingReport } from "./testing-report.js";
export {
  initTestingManifest,
  type InitTestingManifestOptions,
  type InitTestingManifestResult,
} from "./init/init-testing-manifest.js";
export {
  inferTestingManifest,
  type InitInference,
  type InitReport,
  type InitUnsupported,
} from "./init/infer-testing-manifest.js";
export { checkTestingManifest } from "./init/check-testing-manifest.js";
export {
  detectNativeLibc,
  nativePackageNameForPlatform,
  resolveNativeTestingBinary,
  type NativeBinaryResolution,
  type NativeBinarySource,
  type NativeLibc,
  type NativePackageResolver,
} from "./native-platform.js";
export { detectWorkspace, type DetectedWorkspace } from "./init/detect-workspace.js";
