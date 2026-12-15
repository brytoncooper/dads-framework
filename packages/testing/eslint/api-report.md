# API report: @dads-framework/testing-eslint

Published: yes

Regenerate with `npm run api-report`.

Entry point: @dads-framework/testing-eslint

```
- type BoundaryProject: export type BoundaryProject = { readonly name: string; readonly root: string; readonly tags: readonly string[]; readonly projectType: string; readonly isBuildable: boolean; };
- type DepConstraint: export type DepConstraint = { readonly sourceTag: string; readonly onlyDependOnLibsWithTags?: readonly string[]; readonly notDependOnLibsWithTags?: readonly string[]; readonly bannedExternalImports?: readonly string[]; };
- type EslintBoundaryPlugin: export type EslintBoundaryPlugin = { readonly rules: { readonly "enforce-module-boundaries": EslintRuleDefinition; }; };
- type EslintReportDescriptor: export type EslintReportDescriptor = { readonly node: unknown; readonly messageId: string; readonly data?: Readonly<Record<string, string>>; };
- type EslintRuleContext: export type EslintRuleContext = { readonly options: readonly unknown[]; readonly filename?: string; readonly getFilename?: () => string; readonly report: (descriptor: EslintReportDescriptor) => void; };
- type EslintRuleDefinition: export type EslintRuleDefinition = { readonly meta: Readonly<Record<string, unknown>>; readonly create: (context: EslintRuleContext) => EslintRuleListener; };
- type EslintRuleListener: export type EslintRuleListener = Readonly<Record<string, (node: unknown) => void>>;
- type ModuleBoundariesOptions: export type ModuleBoundariesOptions = { readonly enforceBuildableLibDependency?: boolean; readonly banTransitiveDependencies?: boolean; readonly allow?: readonly string[]; readonly depConstraints?: readonly DepConstraint[]; };
- type WorkspaceBoundaryIndex: export type WorkspaceBoundaryIndex = { readonly workspaceRoot: string; readonly projects: readonly BoundaryProject[]; readonly findProjectForRelPath: (relPath: string) => BoundaryProject | undefined; readonly resolveAliasTarget: (specifier: string) => BoundaryProject | undefined; readonly isDeclaredForFile: (absFilePath: string, packageName: string) => boolean; readonly hasDependencyPath: (fromProject: string, toProject: string) => boolean; };
- function createEnforceModuleBoundariesRule: export declare function createEnforceModuleBoundariesRule(overrideIndex?: WorkspaceBoundaryIndex): EslintRuleDefinition;
- const enforceModuleBoundariesPlugin: export declare const enforceModuleBoundariesPlugin: EslintBoundaryPlugin;
- function extractBoundaryPackageName: export declare function extractBoundaryPackageName(specifier: string): string;
- function findBoundaryWorkspaceRoot: export declare function findBoundaryWorkspaceRoot(startDir: string): string;
- function getCachedWorkspaceBoundaryIndex: export declare function getCachedWorkspaceBoundaryIndex(workspaceRoot: string): WorkspaceBoundaryIndex;
- function loadWorkspaceBoundaryIndex: export declare function loadWorkspaceBoundaryIndex(workspaceRoot: string): WorkspaceBoundaryIndex;
```
