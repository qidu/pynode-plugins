//! The MCP face of the server, adapted from Flectar Mail's bridge
//! (`src/agents/bridge.rs`): the same handshake, tool listing and result
//! shape, but each call goes straight to this process's [`Core`] through the
//! ported call layer, instead of to a running app over a loopback socket.

use crate::{protocol, server, tools};
use flectar_mail_core::Core;
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
        ListToolsResult, MetaObject, PaginatedRequestParams, ServerCapabilities, ServerConfig,
        Tool, ToolAnnotations,
    },
    service::RequestContext,
};
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub(crate) struct Mcp {
    core: Arc<Core>,
    limiter: Arc<Mutex<server::RateLimiter>>,
}

impl Mcp {
    pub(crate) fn new(core: Arc<Core>) -> Self {
        Self {
            core,
            limiter: Arc::new(Mutex::new(server::RateLimiter::default())),
        }
    }
}

impl ServerHandler for Mcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(
                Implementation::new("pynode_mail", env!("CARGO_PKG_VERSION"))
                    .with_title("PyNode Mail"),
            )
            .with_instructions(tools::INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(
            tools::TOOLS.iter().map(mcp_tool).collect(),
        ))
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        tools::find(name).map(mcp_tool)
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let agent = context
            .client_info()
            .map(|client| client.title.unwrap_or(client.name))
            .unwrap_or_default();
        let request = protocol::Request {
            protocol: protocol::PROTOCOL,
            version: env!("CARGO_PKG_VERSION").to_owned(),
            agent,
            tool: request.name.into_owned(),
            arguments: request.arguments.unwrap_or_default(),
        };
        let response = server::answer(&self.core, &self.limiter, request).await;
        let mut result = if response.is_error {
            CallToolResult::error(vec![ContentBlock::text(response.text)])
        } else {
            CallToolResult::success(vec![ContentBlock::text(response.text)])
        };
        result.structured_content = response.structured;
        Ok(result.into())
    }
}

/// A tool as MCP describes it.
fn mcp_tool(tool: &tools::Tool) -> Tool {
    let schema = match (tool.input_schema)() {
        serde_json::Value::Object(schema) => schema,
        _ => serde_json::Map::new(),
    };
    let described = Tool::new(tool.name, tool.description, Arc::new(schema))
        .with_title(tool.title)
        .with_annotations(
            ToolAnnotations::with_title(tool.title)
                .read_only(tool.effect.read_only)
                .destructive(tool.effect.destructive)
                .idempotent(tool.effect.idempotent)
                .open_world(false),
        );
    if !tool.effect.asks_user {
        return described;
    }
    // Claude Code then asks the user before every call, even when its other
    // tools run without asking.
    let mut meta = MetaObject::new();
    meta.0.insert(
        "anthropic/requiresUserInteraction".into(),
        serde_json::Value::Bool(true),
    );
    described.with_meta(meta)
}
