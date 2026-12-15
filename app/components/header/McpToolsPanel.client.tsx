import { useCallback, useEffect, useMemo, useState } from 'react';
import { classNames } from '~/utils/classNames';

interface ToolItem {
  name: string;
  description?: string;
  scope?: string;
  method?: string;
  endpoint?: string;
  inputSchema?: {
    properties?: Record<string, { type?: string }>;
    required?: string[];
  };
  annotations?: {
    readOnlyHint?: boolean;
  };
}

interface WorkspaceToolsResponse {
  tools: ToolItem[];
  endpoints?: {
    toolsUrl?: string;
    mcpUrl?: string;
  };
}

interface McpToolsResponse {
  configured: boolean;
  serverInfo?: { name?: string; version?: string } | null;
  tools: ToolItem[];
  error?: string;
}

export function McpToolsPanel() {
  const [source, setSource] = useState<'workspace' | 'mcp'>('workspace');
  const [workspaceData, setWorkspaceData] = useState<WorkspaceToolsResponse | null>(null);
  const [mcpData, setMcpData] = useState<McpToolsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [argsText, setArgsText] = useState('{}');
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const loadTools = useCallback(async (refresh = false) => {
    setLoading(true);

    try {
      const [wsRes, mcpRes] = await Promise.all([
        fetch('/api/workspace/tools', { credentials: 'include' }),
        fetch(`/api/mcp/tools${refresh ? '?refresh=1' : ''}`, { credentials: 'include' }),
      ]);
      const wsJson = (await wsRes.json()) as WorkspaceToolsResponse;
      const mcpJson = (await mcpRes.json()) as McpToolsResponse;
      setWorkspaceData(wsJson);
      setMcpData(mcpJson);
    } catch {
      setMcpData({ configured: false, tools: [], error: 'Failed to load tools.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTools(false);
  }, [loadTools]);

  const activeTools = useMemo(
    () => (source === 'workspace' ? (workspaceData?.tools ?? []) : (mcpData?.tools ?? [])),
    [source, workspaceData, mcpData],
  );

  const filteredTools = useMemo(() => {
    const term = query.trim().toLowerCase();

    if (!term) {
      return activeTools;
    }

    return activeTools.filter(
      (tool) => tool.name.toLowerCase().includes(term) || (tool.description || '').toLowerCase().includes(term),
    );
  }, [activeTools, query]);

  const selectedTool = useMemo(
    () => activeTools.find((tool) => tool.name === selectedName) ?? null,
    [activeTools, selectedName],
  );

  const handleSelectTool = (tool: ToolItem) => {
    setSelectedName(tool.name);
    setOutput(null);
    setRunError(null);

    const template: Record<string, unknown> = {};
    const props = tool.inputSchema?.properties ?? {};
    const required = tool.inputSchema?.required ?? [];

    for (const key of required) {
      const type = props[key]?.type;
      template[key] =
        type === 'integer' || type === 'number' ? 0 : type === 'boolean' ? false : type === 'array' ? [] : '';
    }

    setArgsText(JSON.stringify(template, null, 2));
  };

  const handleRunMcpTool = async () => {
    if (!selectedTool || running || source !== 'mcp') {
      return;
    }

    setRunning(true);
    setRunError(null);
    setOutput(null);

    try {
      const parsedArgs = argsText.trim() ? (JSON.parse(argsText) as Record<string, unknown>) : {};
      const res = await fetch('/api/mcp/call', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ name: selectedTool.name, arguments: parsedArgs }),
      });

      const json = (await res.json()) as { text?: string; error?: string };

      if (!res.ok) {
        setRunError(json.error || 'Tool call failed.');
      } else {
        setOutput(json.text || '');
      }
    } catch (error) {
      setRunError(error instanceof Error ? error.message : 'Invalid JSON arguments.');
    } finally {
      setRunning(false);
    }
  };

  if (loading) {
    return <div className="py-6 text-center text-xs text-bolt-elements-textSecondary">Loading tools...</div>;
  }

  return (
    <div className="space-y-3 text-xs text-bolt-elements-textPrimary">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 p-0.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor">
          <button
            type="button"
            onClick={() => {
              setSource('workspace');
              setSelectedName(null);
            }}
            className={classNames(
              'px-2.5 py-1 rounded text-xs transition-theme',
              source === 'workspace'
                ? 'bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary font-medium'
                : 'text-bolt-elements-textSecondary',
            )}
          >
            Workspace ({workspaceData?.tools?.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => {
              setSource('mcp');
              setSelectedName(null);
            }}
            className={classNames(
              'px-2.5 py-1 rounded text-xs transition-theme',
              source === 'mcp'
                ? 'bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary font-medium'
                : 'text-bolt-elements-textSecondary',
            )}
          >
            MCP ({mcpData?.tools?.length ?? 0})
          </button>
        </div>

        <button
          type="button"
          onClick={() => loadTools(true)}
          className="px-2 py-1 rounded border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 hover:bg-bolt-elements-background-depth-3"
        >
          Refresh
        </button>
      </div>

      {source === 'mcp' && mcpData?.error && (
        <div className="p-2 rounded bg-rose-500/10 border border-rose-500/30 text-rose-400">{mcpData.error}</div>
      )}

      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter tools..."
        className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
      />

      <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
        {filteredTools.map((tool) => {
          const active = tool.name === selectedName;

          return (
            <button
              key={tool.name}
              type="button"
              onClick={() => handleSelectTool(tool)}
              className={classNames(
                'w-full text-left px-2.5 py-1.5 rounded border transition-theme flex items-center justify-between gap-2',
                active
                  ? 'bg-bolt-elements-background-depth-3 border-bolt-elements-borderColorActive'
                  : 'bg-bolt-elements-background-depth-1 border-bolt-elements-borderColor hover:bg-bolt-elements-background-depth-2',
              )}
            >
              <span className="font-mono truncate">{tool.name}</span>
              <span className="text-[10px] text-bolt-elements-textSecondary shrink-0">
                {tool.scope || (tool.annotations?.readOnlyHint ? 'read' : 'write')}
              </span>
            </button>
          );
        })}
      </div>

      {selectedTool && (
        <div className="p-2.5 rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono font-medium truncate">{selectedTool.name}</span>
            {selectedTool.method && selectedTool.endpoint && (
              <span className="font-mono text-[10px] text-bolt-elements-textSecondary shrink-0">
                {selectedTool.method} {selectedTool.endpoint}
              </span>
            )}
          </div>
          {selectedTool.description && (
            <div className="text-[11px] text-bolt-elements-textSecondary">{selectedTool.description}</div>
          )}
          <textarea
            value={argsText}
            onChange={(e) => setArgsText(e.target.value)}
            rows={4}
            spellCheck={false}
            readOnly={source === 'workspace'}
            className="w-full p-2 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor font-mono text-[11px] text-bolt-elements-textPrimary"
          />
          {source === 'mcp' && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={running}
                onClick={handleRunMcpTool}
                className="px-3 py-1 rounded bg-bolt-elements-button-primary-background text-bolt-elements-button-primary-text hover:bg-bolt-elements-button-primary-backgroundHover disabled:opacity-50"
              >
                {running ? 'Running...' : 'Run Tool'}
              </button>
            </div>
          )}
          {runError && <div className="text-rose-400 font-mono text-[11px] break-words">{runError}</div>}
          {output !== null && (
            <pre className="max-h-36 overflow-auto p-2 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor font-mono text-[11px] whitespace-pre-wrap break-words">
              {output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
