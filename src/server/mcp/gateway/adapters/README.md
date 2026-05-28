# MCP Gateway Adapters

This directory contains the adapters for various MCP servers used by the Council Chat gateway.

---

## E2B Sandbox Adapter (v0.97)

The `e2b_sandbox` adapter (`E2BSandboxAdapter`) exposes a single universal tool: `sandbox.run_code`. It executes code in disposable, secure, cloud-based microVMs powered by [E2B](https://e2b.dev/).

This enables the council to test its own code inside isolated VMs with zero pollution of the host VPS.

### Configuration
- **API Key Required**: You must have `E2B_API_KEY` set in your environment variables.
- **Connection Status**: If the API key is missing, the adapter's status is set to `pending` and the tool will not be visible/executable. Once the API key is present, it transitions to `ready`.
- **Requires Confirmation**: The tool is configured with `requires_confirm: true` on its first run to ensure safety. Bibi can later toggle this in the settings.
- **Rate Limit**: Max 10 concurrent sandboxes to avoid hitting E2B free tier limits.

### Tool: `sandbox.run_code`

#### Parameters
- `language` (`"python" | "node" | "bash"`): The execution environment.
- `code` (`string`): The script or commands to run.
- `timeout_ms` (`number`, optional): Timeout in milliseconds. Defaults to `60000` (60s), hard cap at `300000` (300s).
- `files` (`Record<string, string>`, optional): A map of file paths to their file contents to be written to the sandbox filesystem prior to code execution.

#### Returns
- `stdout` (`string`): Standard output from the execution.
- `stderr` (`string`): Standard error output or failure messages.
- `exit_code` (`number`): The command's exit code (0 if success, -1 on timeout/crashes, or process exit code).
- `duration_ms` (`number`): Execution time.

---

### Usage Examples

Here are typical prompts or use-cases of the tool:

#### 1. Test a Python Snippet
Useful for calculating math, manipulating datasets, or running dynamic calculations.
```json
{
  "language": "python",
  "code": "import math\nprint(f'Pi: {math.pi}')\nprint(f'Factorial: {math.factorial(10)}')"
}
```

#### 2. Validate a Node Script Before Commit
Useful for testing JS/TS logic or verifying syntax prior to check-in.
```json
{
  "language": "node",
  "code": "const fs = require('fs');\nfs.writeFileSync('/tmp/hello.txt', 'Hello from Node!');\nconsole.log(fs.readFileSync('/tmp/hello.txt', 'utf8'));"
}
```

#### 3. Run Bash Scripts and Process Input Files
Useful for compiling code, testing build chains, or working on complex setups.
```json
{
  "language": "bash",
  "code": "cat /tmp/data.csv | cut -d',' -f2 | sort | uniq -c",
  "files": {
    "/tmp/data.csv": "id,name,role\n1,Alice,admin\n2,Bob,user\n3,Charlie,user"
  }
}
```
