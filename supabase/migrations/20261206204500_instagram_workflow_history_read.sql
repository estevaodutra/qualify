CREATE INDEX IF NOT EXISTS instagram_comment_logs_execution_idx
  ON public.instagram_comment_logs (execution_id) WHERE execution_id IS NOT NULL;

DROP POLICY IF EXISTS "Workspace can view Instagram comment executions" ON public.workflow_executions;
CREATE POLICY "Workspace can view Instagram comment executions"
  ON public.workflow_executions FOR SELECT TO authenticated
  USING (trigger_type = 'instagram_comment' AND EXISTS (
    SELECT 1 FROM public.instagram_comment_logs AS log
    WHERE log.execution_id = workflow_executions.id
      AND log.workflow_id = workflow_executions.sequence_id
      AND log.status IN ('matched', 'sent', 'error')
  ));

DROP POLICY IF EXISTS "Workspace can view Instagram comment node executions" ON public.workflow_node_executions;
CREATE POLICY "Workspace can view Instagram comment node executions"
  ON public.workflow_node_executions FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.workflow_executions AS execution
    WHERE execution.id = workflow_node_executions.execution_id
      AND execution.trigger_type = 'instagram_comment'
  ));
