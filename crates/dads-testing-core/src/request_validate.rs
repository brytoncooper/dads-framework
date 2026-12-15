//! Request-shape refusals that need nothing but the request itself: protocol version and the
//! flag combinations the planner never accepts.
use crate::execute::{TestingError, message};
use crate::protocol::{NativeRequest, Operation, PROTOCOL_SCHEMA_VERSION};

pub(crate) fn validate_request(request: &NativeRequest) -> Result<(), TestingError> {
    if request.schema_version != PROTOCOL_SCHEMA_VERSION {
        return Err(message(format!(
            "Unsupported request schemaVersion {}. Expected 1.",
            request.schema_version
        )));
    }
    if request.head.is_some() && request.base.is_none() {
        return Err(TestingError::HeadWithoutBase);
    }
    if request.all && (request.base.is_some() || request.head.is_some()) {
        return Err(message("--all cannot be combined with --base or --head."));
    }
    if request.all && !request.task_ids.is_empty() {
        return Err(message(
            "--all cannot be combined with --task. Use --only --task <id> to run only the requested tasks and their prerequisites.",
        ));
    }
    if request.only {
        if request.all || request.base.is_some() || request.head.is_some() {
            return Err(message(
                "--only cannot be combined with --all, --base, or --head.",
            ));
        }
        if request.task_ids.is_empty()
            && request.projects.is_empty()
            && request.targets.is_empty()
            && request.task_kinds.is_empty()
        {
            return Err(message(
                "--only requires at least one --task, --project, --target, or --kind selector.",
            ));
        }
    }
    if request.plan_file.is_some() {
        if request.operation != Operation::Run {
            return Err(message(
                "--plan-file is only supported for the run operation.",
            ));
        }
        if request.all
            || request.only
            || request.base.is_some()
            || request.head.is_some()
            || !request.task_ids.is_empty()
        {
            return Err(message(
                "--plan-file cannot be combined with --all, --only, --base, --head, or --task.",
            ));
        }
    }
    Ok(())
}
