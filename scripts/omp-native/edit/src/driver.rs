use std::{future::{Future, poll_fn}, pin::Pin, sync::{Arc, Mutex}, task::{Context, Poll, Waker}};

use async_trait::async_trait;
use serde_json::{Value, json};

use crate::{ApplyOutcome, ApplyRequest, EditError, EditResult, EditWriter, PreviewBatch,
    Session, WriteRequest, WriteResponse, recovery::recover};

pub fn preview(session: &mut Session) -> Value {
    if !session.preview_pending() { return Value::Null; }
    let batch = loop {
        let batch = session.preview();
        let missing = session.take_recovery_misses();
        if missing.is_empty() { break batch; }
        provide_recovery(session, missing);
    };
    let PreviewBatch { generation, streaming, files } = batch;
    let files: Vec<_> = files.iter().map(|file| json!({
        "path": file.display, "diff": file.diff, "error": file.error,
        "op": file.op.map(|op| op.as_str()), "rename": file.rename,
        "firstChangedLine": file.first_changed_line,
    })).collect();
    json!({"generation": generation, "streaming": streaming, "files": files,
        "urls": session.take_unresolved()})
}

fn provide_recovery(session: &mut Session, missing: Vec<String>) {
    for authored in missing {
        let answer = recover(&session.config().policy.cwd, &authored);
        session.provide_recovery(authored, answer);
    }
}

#[derive(Default)]
struct Mailbox {
    requested: Option<WriteRequest>,
    reply: Option<EditResult<WriteResponse>>,
}

struct Writer(Arc<Mutex<Mailbox>>);

#[async_trait]
impl EditWriter for Writer {
    async fn write(&self, request: WriteRequest) -> EditResult<WriteResponse> {
        self.0.lock().unwrap().requested = Some(request);
        // The browser will resume us with the writer's result, not on a Rust scheduler.
        poll_fn(|_| match self.0.lock().unwrap().reply.take() {
            Some(result) => Poll::Ready(result),
            None => Poll::Pending,
        }).await
    }
}

type ApplyFuture = Pin<Box<dyn Future<Output = (Session, EditResult<ApplyOutcome>)>>>;

pub struct Apply {
    future: ApplyFuture,
    mailbox: Arc<Mutex<Mailbox>>,
}

pub enum Step {
    Write(Value),
    Finished(Value),
    MissingUrls(Session, Vec<String>, Value),
}

impl Apply {
    pub fn new(mut session: Session, request: ApplyRequest) -> Self {
        loop {
            let missing = session.apply_recovery_misses();
            if missing.is_empty() { break; }
            provide_recovery(&mut session, missing);
        }
        let mailbox = Arc::new(Mutex::new(Mailbox::default()));
        let writer = Writer(Arc::clone(&mailbox));
        let future = Box::pin(async move {
            let result = session.apply(request, &writer).await;
            (session, result)
        });
        Self { future, mailbox }
    }

    pub fn reply(&mut self, result: EditResult<WriteResponse>) {
        self.mailbox.lock().unwrap().reply = Some(result);
    }

    pub fn step(&mut self) -> Step {
        match self.future.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
            Poll::Pending => {
                let write = self.mailbox.lock().unwrap().requested.take().unwrap();
                let op = if write.move_to.is_some() { "move" } else { write.op.as_str() };
                Step::Write(json!({
                    "path": write.absolute, "displayPath": write.display, "op": op,
                    "moveTo": write.move_to, "content": write.content,
                    "flushLsp": write.flush_lsp, "lspBatchId": write.lsp_batch_id,
                }))
            },
            Poll::Ready((mut session, Err(error))) if matches!(error, EditError::UnresolvedUrl(_)) => {
                let urls = session.take_unresolved();
                if urls.is_empty() { Step::Finished(failed(&error)) }
                else { Step::MissingUrls(session, urls, failed(&error)) }
            },
            Poll::Ready((_, Err(error))) => Step::Finished(failed(&error)),
            Poll::Ready((_, Ok(outcome))) => {
                let files: Vec<_> = outcome.files.into_iter().map(|file| json!({
                    "path": file.absolute, "displayPath": file.display, "op": file.op.as_str(),
                    "moveTo": file.move_to, "diff": file.diff, "firstChangedLine": file.first_changed_line,
                    "oldText": file.old_text, "newText": file.new_text,
                    "snapshotsPruned": file.snapshots_pruned, "diagnosticsJson": file.diagnostics_json,
                    "warnings": file.warnings, "text": file.text, "parseRegressed": file.parse_regressed,
                })).collect();
                Step::Finished(json!({"text": outcome.text, "files": files, "isError": false}))
            },
        }
    }
}

pub fn failed(error: &EditError) -> Value {
    json!({"text": error.to_string(), "files": [], "isError": true, "errorKind": error.kind()})
}
