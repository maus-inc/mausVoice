using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace WebView2Probe;

/// <summary>
/// Hosts the real preview app inside the Windows WebView2 runtime and checks the
/// backup password field there. The Edge renderer is the thing that draws the
/// native reveal control, so this is the only place the suppression can be
/// observed end to end.
/// </summary>
internal static class Program
{
    private const string PreviewHost = "mausvoice.preview";
    private const string PreviewPath = "/index.html#/c/backup-flow";
    private const string RevealRule = "::-ms-reveal";
    private static readonly TimeSpan StepTimeout = TimeSpan.FromSeconds(60);
    private static readonly string CaptureDir = Path.Combine(AppContext.BaseDirectory, "captures");

    [STAThread]
    private static int Main(string[] args)
    {
        var distPath = Path.GetFullPath(
            args.Length > 0 ? args[0] : Path.Combine("apps", "preview", "dist"));
        if (!File.Exists(Path.Combine(distPath, "index.html")))
        {
            Console.Error.WriteLine($"no preview build at {distPath}");
            return 1;
        }

        Directory.CreateDirectory(CaptureDir);
        using var form = new Form
        {
            Width = 1200,
            Height = 900,
            Text = "mausVoice WebView2 probe",
        };
        using var web = new WebView2 { Dock = DockStyle.Fill };
        form.Controls.Add(web);

        var exitCode = 1;
        form.Shown += async (_, _) =>
        {
            try
            {
                exitCode = await RunAsync(web, distPath);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error);
                exitCode = 1;
            }
            finally
            {
                form.Close();
            }
        };
        Application.Run(form);
        return exitCode;
    }

    private static async Task<int> RunAsync(WebView2 web, string distPath)
    {
        var userDataFolder = Path.Combine(Path.GetTempPath(), "mausvoice-webview2-probe");
        var environment = await CoreWebView2Environment.CreateAsync(null, userDataFolder, null);
        await web.EnsureCoreWebView2Async(environment);
        Console.WriteLine($"webview2-runtime: {web.CoreWebView2.Environment.BrowserVersionString}");
        Console.WriteLine($"user-agent: {web.CoreWebView2.Settings.UserAgent}");
        web.CoreWebView2.SetVirtualHostNameToFolderMapping(
            PreviewHost,
            distPath,
            CoreWebView2HostResourceAccessKind.Allow);
        Console.WriteLine($"serving: {distPath} as https://{PreviewHost}/");

        var navigated = new TaskCompletionSource<CoreWebView2NavigationCompletedEventArgs>();
        void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs args) => navigated.TrySetResult(args);
        web.CoreWebView2.NavigationCompleted += OnNavigationCompleted;
        web.CoreWebView2.Navigate($"https://{PreviewHost}{PreviewPath}");
        var navigation = await navigated.Task.WaitAsync(StepTimeout);
        web.CoreWebView2.NavigationCompleted -= OnNavigationCompleted;
        Console.WriteLine($"navigation: success={navigation.IsSuccess} status={navigation.WebErrorStatus}");
        await Task.Delay(2000);
        await DumpAsync(web, "startup");

        try
        {
            await WaitForAsync(web, StepReadyScript, "ready");
        }
        catch (TimeoutException)
        {
            await DumpAsync(web, "no-step-button");
            await CaptureAsync(web, "webview2-no-step-button.png");
            throw;
        }
        await EvalAsync(web, ClickStepScript);
        await WaitForAsync(web, PasswordReadyScript, "found");
        await EvalAsync(
            web,
            "document.querySelector('input[type=\"password\"]').scrollIntoView({ block: 'center' }); 'scrolled'");
        web.ZoomFactor = 1.5;
        await Task.Delay(800);

        var before = await ReadFieldAsync(web);
        Console.WriteLine($"shipped: {before.Raw}");
        await CaptureAsync(web, "webview2-shipped.png");

        // Control: put the native rule back and capture the field while it is
        // still masked, because the native control only renders for a password
        // input.
        await EvalAsync(
            web,
            "window.__revealProbe = document.createElement('style');" +
            "window.__revealProbe.textContent = 'input::-ms-reveal { display: inline !important; }';" +
            "document.head.appendChild(window.__revealProbe); 'enabled'");
        await Task.Delay(600);
        await CaptureAsync(web, "webview2-native-reenabled.png");
        await EvalAsync(web, "window.__revealProbe.remove(); 'removed'");
        await Task.Delay(400);

        await EvalAsync(web, "document.querySelector('button[aria-label=\"Show password\"]').click(); 'clicked'");
        await Task.Delay(500);
        var revealed = await EvalAsync(web, "document.querySelector('input[type=\"text\"], input[type=\"password\"]').type");
        await CaptureAsync(web, "webview2-revealed.png");

        var checks = new (string Name, bool Passed, string Detail)[]
        {
            ("engine supports the pseudo-element", before.Supports, $"CSS.supports: {before.Supports}"),
            ("rule is scoped to the field", before.ScopedRules.Count > 0, string.Join(" | ", before.ScopedRules)),
            ("no global rule exists", before.AllRules.Count == before.ScopedRules.Count, string.Join(" | ", before.AllRules)),
            ("custom toggle is present", before.Toggle == "present", before.Toggle),
            ("field starts masked", before.InputType == "password", before.InputType),
            ("toggle reveals the value", revealed == "text", revealed),
        };

        foreach (var check in checks)
        {
            Console.WriteLine($"{(check.Passed ? "PASS" : "FAIL")} {check.Name}: {check.Detail}");
        }
        Console.WriteLine($"captures: {CaptureDir}");
        return checks.All((check) => check.Passed) ? 0 : 1;
    }

    private const string StepReadyScript =
        "(() => { const b = [...document.querySelectorAll('button')]" +
        ".find((x) => /create/i.test(x.textContent) && /password/i.test(x.textContent));" +
        " return b ? 'ready' : 'waiting'; })()";

    private const string ClickStepScript =
        "(() => { const b = [...document.querySelectorAll('button')]" +
        ".find((x) => /create/i.test(x.textContent) && /password/i.test(x.textContent));" +
        " b.click(); return 'clicked'; })()";

    private const string PasswordReadyScript =
        "document.querySelector('input[type=\"password\"]') ? 'found' : 'waiting'";

    private sealed record FieldState(
        bool Supports,
        List<string> AllRules,
        List<string> ScopedRules,
        string Toggle,
        string InputType,
        string Raw);

    private static async Task<FieldState> ReadFieldAsync(WebView2 web)
    {
        var script =
            "(() => {" +
            "  const input = document.querySelector('input[type=\"password\"]');" +
            "  const root = input.closest('.MuiOutlinedInput-root');" +
            "  const rules = [];" +
            "  for (const sheet of document.styleSheets) {" +
            "    let list; try { list = sheet.cssRules; } catch { continue; }" +
            "    for (const rule of list) if (rule.selectorText && rule.selectorText.includes('" + RevealRule + "'))" +
            "      rules.push(rule.selectorText);" +
            "  }" +
            "  const classes = [...root.classList];" +
            "  return JSON.stringify({" +
            "    supports: CSS.supports('selector(input" + RevealRule + ")')," +
            "    rules," +
            "    scoped: rules.filter((r) => classes.some((c) => r.includes('.' + c)))," +
            "    toggle: document.querySelector('button[aria-label=\"Show password\"]') ? 'present' : 'missing'," +
            "    inputType: input.type" +
            "  });" +
            "})()";
        var raw = await EvalAsync(web, script);
        using var document = JsonDocument.Parse(raw);
        var root = document.RootElement;
        return new FieldState(
            root.GetProperty("supports").GetBoolean(),
            root.GetProperty("rules").EnumerateArray().Select((item) => item.GetString() ?? "").ToList(),
            root.GetProperty("scoped").EnumerateArray().Select((item) => item.GetString() ?? "").ToList(),
            root.GetProperty("toggle").GetString() ?? "",
            root.GetProperty("inputType").GetString() ?? "",
            raw);
    }

    private static async Task<string> EvalAsync(WebView2 web, string script)
    {
        var raw = await web.CoreWebView2.ExecuteScriptAsync(script);
        return JsonSerializer.Deserialize<string>(raw) ?? "";
    }

    private static async Task WaitForAsync(WebView2 web, string script, string expected)
    {
        var deadline = DateTime.UtcNow + StepTimeout;
        while (DateTime.UtcNow < deadline)
        {
            if (await EvalAsync(web, script) == expected)
            {
                return;
            }
            await Task.Delay(300);
        }
        throw new TimeoutException($"Timed out waiting for {expected} from {script}");
    }

    private static async Task DumpAsync(WebView2 web, string label)
    {
        var state = await EvalAsync(
            web,
            "JSON.stringify({ url: location.href, ready: document.readyState, title: document.title," +
            " text: (document.body && document.body.innerText || '').slice(0, 300) })");
        Console.WriteLine($"state[{label}]: {state}");
    }

    private static async Task CaptureAsync(WebView2 web, string name)
    {
        var path = Path.Combine(CaptureDir, name);
        await using var stream = File.Create(path);
        await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
        Console.WriteLine($"captured: {path}");
    }
}
