import type { LocalNode, LocalConnection } from "@/components/sequences/shared-types";
import { validateWorkflow, type ValidateWorkflowOptions, type WorkflowIssue } from "./validateWorkflow";

export interface ActivationValidationResult {
  valid: boolean;
  errors: string[];
  issues: WorkflowIssue[];
}

interface ValidateActivationOptions extends ValidateWorkflowOptions {
  /** Whether the automation's configured instance is currently connected.
   * Pass `undefined` to skip this check (e.g. automations with no channel
   * dependency yet). */
  instanceConnected?: boolean;
}

export function formatWorkflowIssue(issue: WorkflowIssue): string {
  return issue.nodeId ? `${issue.label}: ${issue.message}` : issue.message;
}

/** Só erros impedem ativar. Avisos vêm em `issues` para a tela mostrar. */
export function validateWorkflowActivation(
  nodes: LocalNode[],
  connections: LocalConnection[],
  options: ValidateActivationOptions = {}
): ActivationValidationResult {
  const issues = validateWorkflow(nodes, connections, options);
  if (options.instanceConnected === false) {
    issues.push({ severity: "error", label: "Fluxo", message: "A instância selecionada para esta automação não está conectada." });
  }
  const errors = issues.filter((issue) => issue.severity === "error").map(formatWorkflowIssue);
  return { valid: errors.length === 0, errors, issues };
}
