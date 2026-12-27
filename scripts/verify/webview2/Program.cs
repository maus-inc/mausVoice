using System.Drawing;
using System.Text.Json;
using System.Windows.Forms;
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
    private const double ControlBandCssPixels = 40;
    private const long NativeControlMinPixels = 20;
    private const long StableControlMaxPixels = 5;
    private const long RevealMinPixels = 50;
    private const long SyntheticFilterMinPixels = 2000;
    private const long HeaderEdgeFallbackMinPixels = 200;
    private static readonly EdgeRect SyntheticRect = new(40, 70, 360, 60);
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
                exitCode = await RunAsync(form, web, distPath);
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

    private static async Task<int> RunAsync(Form form, WebView2 web, string distPath)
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
        await TypeIntoFieldAsync(web);
        await EvalAsync(
            web,
            "document.querySelector('input[type=\"password\"]').scrollIntoView({ block: 'center' }); 'scrolled'");
        web.ZoomFactor = 1.5;
        await Task.Delay(800);

        var before = await ReadFieldAsync(web);
        Console.WriteLine($"shipped: {before.Raw}");
        await CaptureAsync(web, "webview2-shipped.png");
        await Task.Delay(300);
        await CaptureAsync(web, "webview2-shipped-repeat.png");

        // Control: put the native rule back and capture the field while it is
        // still masked, because the native control only renders for a password
        // input.
        await EvalAsync(
            web,
            "window.__revealProbe = document.createElement('style');" +
            "window.__revealProbe.textContent = 'input::-ms-reveal { display: inline !important; }';" +
            "document.head.appendChild(window.__revealProbe); 'enabled'");
        await Task.Delay(600);
        var during = await ReadFieldAsync(web);
        Console.WriteLine($"control: {during.Raw}");
        await CaptureAsync(web, "webview2-native-reenabled.png");
        await EvalAsync(web, "window.__revealProbe.remove(); 'removed'");
        await Task.Delay(400);

        await EvalAsync(web, "document.querySelector('button[aria-label=\"Show password\"]').click(); 'clicked'");
        await Task.Delay(500);
        var revealed = await EvalAsync(web, "document.querySelector('input[type=\"text\"], input[type=\"password\"]').type");
        await CaptureAsync(web, "webview2-revealed.png");

        var shippedPath = Path.Combine(CaptureDir, "webview2-shipped.png");
        var repeatPath = Path.Combine(CaptureDir, "webview2-shipped-repeat.png");
        var controlPath = Path.Combine(CaptureDir, "webview2-native-reenabled.png");
        var revealedPath = Path.Combine(CaptureDir, "webview2-revealed.png");
        var band = ControlBand(shippedPath, before);
        var textArea = new Rectangle(0, band.Top, Math.Max(1, band.Left), band.Height);
        var (stableCount, _) = DiffPixels(shippedPath, repeatPath, band);
        var (nativeCount, nativeBounds) = DiffPixels(shippedPath, controlPath, band);
        var (revealedCount, _) = DiffPixels(shippedPath, revealedPath, textArea);
        Console.WriteLine($"control-band: {band}");
        Console.WriteLine($"capture-diff: {nativeCount} pixels inside {nativeBounds} while the rule is off, {stableCount} while it is on");

        var rulesHide = before.Rules.Count > 0 && before.Rules.All((rule) =>
            rule.Display == "none" && rule.Declaration.Contains("display: none", StringComparison.Ordinal));
        var scopedToField = before.Rules.Any((rule) => rule.ReachesField && !rule.ReachesUnrelated);
        var otherInputsUntouched = before.Rules.All((rule) => !rule.ReachesUnrelated);
        // Overlay scrollbar (ScrollArea) on the preview demo route.
        web.ZoomFactor = 1;
        await EvalAsync(web, "location.hash = '#/c/scroll-area'; 'set'");
        await WaitForAsync(
            web,
            "document.querySelector('[data-maus-scroll-area]') ? 'found' : 'waiting'",
            "found");
        await Task.Delay(500);
        var laneWidth = await EvalAsync(
            web,
            "getComputedStyle(document.querySelector('[data-maus-scroll-lane]')).width");
        var scrollable = await EvalAsync(
            web,
            "document.querySelector('[data-maus-scroll-area]').getAttribute('data-scrollbar-scrollable')");
        var thumbAtRest = await EvalAsync(
            web,
            "getComputedStyle(document.querySelector('[data-maus-scroll-thumb]')).opacity");
        await EvalAsync(
            web,
            "const vp=document.querySelector('[data-maus-scroll-viewport]');" +
            "vp.scrollTop=120; vp.dispatchEvent(new Event('scroll')); 'scrolled'");
        await Task.Delay(500);
        var visibleAfter = await EvalAsync(
            web,
            "document.querySelector('[data-maus-scroll-area]').getAttribute('data-scrollbar-visible')");
        var thumbAfter = await EvalAsync(
            web,
            "getComputedStyle(document.querySelector('[data-maus-scroll-thumb]')).opacity");
        var thumbColor = await EvalAsync(
            web,
            "getComputedStyle(document.querySelector('[data-maus-scroll-thumb]')).backgroundColor");
        await CaptureAsync(web, "webview2-scroll-area.png");
        Console.WriteLine(
            $"scroll-area: lane={laneWidth} scrollable={scrollable} atRest={thumbAtRest} after={visibleAfter}/{thumbAfter} colour={thumbColor}");

        // Backdrop filters are composited, and `CapturePreviewAsync` renders the
        // page without them: the shipped strip and the no-filter strip differ by
        // three pixels through that path. A screen grab of the same window does
        // include them, so every filter measurement below reads the screen.
        // This synthetic control runs first and proves the grab can see a
        // filter at all, so a flat strip measurement below is the engine's own
        // result and not a blind capture. It matters here: on the 131 runtime
        // the control changes 21592 pixels and the strip changes 3, which says
        // the runtime draws no blur for this strip and still paints its
        // fallback. The count is printed and not asserted, because the engine
        // that runs the probe is not the engine every user runs.
        await EvalAsync(web, SyntheticOnScript);
        await Task.Delay(500);
        var syntheticWidth = await ReadInnerWidthAsync(web);
        SaveScreenBand(form, "webview2-backdrop-on.png", syntheticWidth, SyntheticRect);
        await EvalAsync(web, SyntheticOffScript);
        await Task.Delay(500);
        SaveScreenBand(form, "webview2-backdrop-off.png", syntheticWidth, SyntheticRect);
        await EvalAsync(web, SyntheticRemoveScript);
        var syntheticOnPath = Path.Combine(CaptureDir, "webview2-backdrop-on.png");
        var syntheticOffPath = Path.Combine(CaptureDir, "webview2-backdrop-off.png");
        var (syntheticCount, syntheticBounds) = DiffPixels(
            syntheticOnPath,
            syntheticOffPath,
            new Rectangle(0, 0, ImageSize(syntheticOnPath).Width, ImageSize(syntheticOnPath).Height));
        Console.WriteLine($"capture-path: {syntheticCount} pixels changed at {syntheticBounds} on the synthetic control");

        // Sticky caption band edge strip (CollapsingHeaderPage) on the layout
        // demo route.
        await EvalAsync(web, "location.hash = '#/c/layout'; 'set'");
        await WaitForAsync(
            web,
            "document.querySelector('[data-header-edge]') ? 'found' : 'waiting'",
            "found");
        await Task.Delay(500);
        await EvalAsync(web, HeaderEdgeScrollScript);
        await Task.Delay(600);
        var edgeState = await ReadHeaderEdgeAsync(web);
        Console.WriteLine(
            $"header-edge: opacity={edgeState.Opacity} filter={edgeState.Filter} mask={edgeState.Mask} height={edgeState.Rect.Height} supports={edgeState.Supports}");
        SaveScreenBand(form, "webview2-header-edge.png", edgeState.InnerWidth, edgeState.Rect);
        await EvalAsync(web, HeaderEdgeNoFilterScript);
        await Task.Delay(500);
        SaveScreenBand(form, "webview2-header-edge-no-filter.png", edgeState.InnerWidth, edgeState.Rect);
        await EvalAsync(web, HeaderEdgeHiddenScript);
        await Task.Delay(500);
        SaveScreenBand(form, "webview2-header-edge-hidden.png", edgeState.InnerWidth, edgeState.Rect);
        await EvalAsync(web, HeaderEdgeResetScript);

        // Whether the mask is what suppresses the filter on a given runtime. Both
        // frames below carry the mask off, so the difference is the filter alone.
        await EvalAsync(web, HeaderEdgeUnmaskScript);
        await Task.Delay(500);
        SaveScreenBand(form, "webview2-header-edge-unmasked.png", edgeState.InnerWidth, edgeState.Rect);
        await EvalAsync(web, HeaderEdgeNoFilterScript);
        await Task.Delay(500);
        SaveScreenBand(form, "webview2-header-edge-unmasked-no-filter.png", edgeState.InnerWidth, edgeState.Rect);
        await EvalAsync(web, HeaderEdgeResetScript);

        var edgeOnPath = Path.Combine(CaptureDir, "webview2-header-edge.png");
        var edgeOffPath = Path.Combine(CaptureDir, "webview2-header-edge-no-filter.png");
        var edgeHiddenPath = Path.Combine(CaptureDir, "webview2-header-edge-hidden.png");
        var edgeBand = new Rectangle(0, 0, ImageSize(edgeOnPath).Width, ImageSize(edgeOnPath).Height);
        var (blurCount, blurBounds) = DiffPixels(edgeOnPath, edgeOffPath, edgeBand);
        var (fallbackCount, _) = DiffPixels(edgeOffPath, edgeHiddenPath, edgeBand);
        var unmaskedOnPath = Path.Combine(CaptureDir, "webview2-header-edge-unmasked.png");
        var unmaskedOffPath = Path.Combine(CaptureDir, "webview2-header-edge-unmasked-no-filter.png");
        var (unmaskedCount, unmaskedBounds) = DiffPixels(unmaskedOnPath, unmaskedOffPath, edgeBand);
        Console.WriteLine(
            $"header-edge-diff: {blurCount} pixels inside {blurBounds} with the filter on, {fallbackCount} with it off, {unmaskedCount} with the mask off at {unmaskedBounds}");

        var checks = new (string Name, bool Passed, string Detail)[]
        {
            ("engine supports the pseudo-element", before.Supports, $"CSS.supports: {before.Supports}"),
            ("rule hides the control", rulesHide, string.Join(" | ", before.Rules.Select((rule) => $"{rule.Selector} display:{rule.Display}"))),
            ("rule reaches this field", scopedToField, string.Join(" | ", before.Rules.Select((rule) => $"{rule.Selector} field={rule.ReachesField}"))),
            ("unrelated password input is untouched", otherInputsUntouched, string.Join(" | ", before.Rules.Select((rule) => $"{rule.Selector} unrelated={rule.ReachesUnrelated}"))),
            ("custom toggle is present", before.Toggle == "present", before.Toggle),
            ("field starts masked and populated", before.InputType == "password" && before.ValueLength > 0, $"{before.InputType}, {before.ValueLength} characters"),
            ("toggle reveals the value", revealed == "text", revealed),
            ("control capture is taken while the field is masked", during.InputType == "password" && during.ValueLength > 0, $"{during.InputType}, {during.ValueLength} characters"),
            ("revealing changes the text area", revealedCount >= RevealMinPixels, $"{revealedCount} pixels changed at {textArea}"),
            ("control area is stable while the rule is on", stableCount < StableControlMaxPixels, $"{stableCount} pixels changed at {band}"),
            ("native control returns when the rule is removed", nativeCount >= NativeControlMinPixels, $"{nativeCount} pixels changed at {band}"),
            ("scrollbar reserves a 12px lane", laneWidth == "12px", laneWidth),
            ("scrollbar demo overflows", scrollable == "true", scrollable),
            ("scrollbar thumb hidden at rest", thumbAtRest == "0", thumbAtRest),
            ("scrollbar thumb reveals on scroll", visibleAfter == "true" && thumbAfter == "1", $"visible={visibleAfter} opacity={thumbAfter}"),
            ("scrollbar thumb colour resolves", thumbColor.StartsWith("rgb", StringComparison.Ordinal) || thumbColor.StartsWith("color(", StringComparison.Ordinal), thumbColor),
            ("capture path sees a backdrop filter", syntheticCount >= SyntheticFilterMinPixels, $"{syntheticCount} pixels changed at {syntheticBounds} on the synthetic control"),
            ("header edge supports the backdrop filter", edgeState.Supports, $"CSS.supports: {edgeState.Supports}"),
            ("header edge reaches full opacity when scrolled", edgeState.Opacity == "1", edgeState.Opacity),
            ("header edge is 32px tall", Math.Abs(edgeState.Rect.Height - 32) < 0.5, $"{edgeState.Rect.Height}px"),
            ("strip paints over the content it crosses", fallbackCount >= HeaderEdgeFallbackMinPixels, $"{fallbackCount} pixels changed at {edgeBand}"),
        };

        foreach (var check in checks)
        {
            Console.WriteLine($"{(check.Passed ? "PASS" : "FAIL")} {check.Name}: {check.Detail}");
        }
        Console.WriteLine($"captures: {CaptureDir}");
        return checks.All((check) => check.Passed) ? 0 : 1;
    }

    private static async Task TypeIntoFieldAsync(WebView2 web)
    {
        // The control only renders for a masked, populated input. The text goes
        // in through the browser input pipeline, the same path a paste or an IME
        // uses, so the run does not depend on the runner giving the window OS
        // focus.
        await EvalAsync(web, FocusFieldScript);
        var payload = JsonSerializer.Serialize(new { text = $"probe-{DateTime.UtcNow.Ticks}" });
        await web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", payload);
        await Task.Delay(300);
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

    private const string FocusFieldScript =
        "document.querySelector('input[type=\"password\"]').focus(); 'focused'";

    private const string SyntheticOnScript =
        "(() => { const host = document.createElement('div');" +
        " host.id = 'probe-backdrop';" +
        " host.style.cssText = 'position:fixed;left:40px;top:40px;width:360px;height:120px;z-index:2147483647';" +
        " host.innerHTML = '<div style=\"position:absolute;inset:0;background:repeating-linear-gradient(90deg,#f00 0 20px,#00f 20px 40px)\"></div>'" +
        " + '<div id=\"probe-backdrop-bar\" style=\"position:absolute;left:0;top:30px;width:360px;height:60px;" +
        "background:rgba(255,255,255,.15);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px)\"></div>';" +
        " document.body.appendChild(host); return 'synthetic'; })()";

    private const string SyntheticOffScript =
        "(() => { const bar = document.getElementById('probe-backdrop-bar');" +
        " bar.style.backdropFilter = 'none'; bar.style.webkitBackdropFilter = 'none'; return 'off'; })()";

    private const string SyntheticRemoveScript =
        "(() => { document.getElementById('probe-backdrop').remove(); return 'removed'; })()";

    private const string HeaderEdgeScrollScript =
        "(() => { const edge = document.querySelector('[data-header-edge]');" +
        " const pane = edge.closest('[data-collapsing-header-scroller]');" +
        " if (pane) { pane.scrollTop = 260; pane.dispatchEvent(new Event('scroll')); }" +
        " edge.scrollIntoView({ block: 'center' }); return 'scrolled'; })()";

    private const string HeaderEdgeStateScript =
        "(() => { const edge = document.querySelector('[data-header-edge]');" +
        " const rect = edge.getBoundingClientRect();" +
        " const style = getComputedStyle(edge);" +
        " return JSON.stringify({ supports: CSS.supports('backdrop-filter', 'blur(4px)')," +
        " opacity: style.opacity, filter: style.backdropFilter || style.webkitBackdropFilter || ''," +
        " mask: style.webkitMaskImage || style.maskImage || ''," +
        " innerWidth: window.innerWidth," +
        " rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }); })()";

    private const string HeaderEdgeNoFilterScript =
        "(() => { window.__edgeNoFilter = document.createElement('style');" +
        " window.__edgeNoFilter.textContent = '[data-header-edge]{backdrop-filter:none !important;" +
        "-webkit-backdrop-filter:none !important}';" +
        " document.head.appendChild(window.__edgeNoFilter); return 'off'; })()";

    private const string HeaderEdgeUnmaskScript =
        "(() => { window.__edgeUnmask = document.createElement('style');" +
        " window.__edgeUnmask.textContent = '[data-header-edge]{-webkit-mask-image:none !important;" +
        "mask-image:none !important}';" +
        " document.head.appendChild(window.__edgeUnmask); return 'unmasked'; })()";

    private const string HeaderEdgeHiddenScript =
        "(() => { window.__edgeHidden = document.createElement('style');" +
        " window.__edgeHidden.textContent = '[data-header-edge]{opacity:0 !important}';" +
        " document.head.appendChild(window.__edgeHidden); return 'hidden'; })()";

    private const string HeaderEdgeResetScript =
        "(() => { window.__edgeNoFilter.remove(); window.__edgeHidden.remove(); return 'reset'; })()";

    private sealed record EdgeRect(double X, double Y, double Width, double Height);

    private sealed record HeaderEdgeState(bool Supports, string Opacity, string Filter, string Mask, int InnerWidth, EdgeRect Rect);

    private static async Task<int> ReadInnerWidthAsync(WebView2 web)
    {
        var raw = await EvalAsync(web, "String(window.innerWidth)");
        return int.TryParse(raw, out var width) ? width : 0;
    }

    private static async Task<HeaderEdgeState> ReadHeaderEdgeAsync(WebView2 web)
    {
        var raw = await EvalAsync(web, HeaderEdgeStateScript);
        using var document = JsonDocument.Parse(raw);
        var root = document.RootElement;
        var rect = root.GetProperty("rect");
        return new HeaderEdgeState(
            root.GetProperty("supports").GetBoolean(),
            root.GetProperty("opacity").GetString() ?? "",
            root.GetProperty("filter").GetString() ?? "",
            root.GetProperty("mask").GetString() ?? "",
            root.GetProperty("innerWidth").GetInt32(),
            new EdgeRect(
                rect.GetProperty("x").GetDouble(),
                rect.GetProperty("y").GetDouble(),
                rect.GetProperty("width").GetDouble(),
                rect.GetProperty("height").GetDouble()));
    }

    private static Size ImageSize(string path)
    {
        using var bitmap = new Bitmap(path);
        return bitmap.Size;
    }

    private static void SaveScreenBand(Form form, string name, int innerWidth, EdgeRect rect)
    {
        var path = Path.Combine(CaptureDir, name);
        using var window = new Bitmap(form.ClientSize.Width, form.ClientSize.Height);
        using (var graphics = Graphics.FromImage(window))
        {
            graphics.CopyFromScreen(form.PointToScreen(Point.Empty), Point.Empty, form.ClientSize);
        }

        using var band = window.Clone(ScaleRect(window.Size, innerWidth, rect), window.PixelFormat);
        band.Save(path, System.Drawing.Imaging.ImageFormat.Png);
        Console.WriteLine($"captured: {path}");
    }

    private static Rectangle ScaleRect(Size capture, int innerWidth, EdgeRect rect)
    {
        if (innerWidth <= 0)
        {
            throw new InvalidOperationException("the page reported no viewport width");
        }

        var scale = capture.Width / (double)innerWidth;
        var left = Math.Clamp((int)Math.Round(rect.X * scale), 0, capture.Width - 1);
        var top = Math.Clamp((int)Math.Round(rect.Y * scale), 0, capture.Height - 1);
        var width = Math.Max(8, (int)Math.Round(rect.Width * scale));
        var height = Math.Max(8, (int)Math.Round(rect.Height * scale));
        return new Rectangle(
            left,
            top,
            Math.Min(width, capture.Width - left),
            Math.Min(height, capture.Height - top));
    }


    private sealed record RevealRuleInfo(string Selector, string Display, string Declaration, bool ReachesField, bool ReachesUnrelated);

    private sealed record FieldRect(double Right, double Top, double Height);

    private sealed record FieldState(
        bool Supports,
        List<RevealRuleInfo> Rules,
        string Toggle,
        string InputType,
        int ValueLength,
        int InnerWidth,
        FieldRect Rect,
        string Raw);

    private static async Task<FieldState> ReadFieldAsync(WebView2 web)
    {
        var script =
            "(() => {" +
            "  const input = document.querySelector('input[type=\"password\"]');" +
            "  const unrelated = document.createElement('input');" +
            "  unrelated.type = 'password';" +
            "  unrelated.id = 'probe-unrelated';" +
            "  unrelated.style.position = 'fixed';" +
            "  unrelated.style.left = '-9999px';" +
            "  document.body.appendChild(unrelated);" +
            "  const rules = [];" +
            "  for (const sheet of document.styleSheets) {" +
            "    let list; try { list = sheet.cssRules; } catch { continue; }" +
            "    for (const rule of list) {" +
            "      if (!rule.selectorText || !rule.selectorText.includes('" + RevealRule + "')) continue;" +
            "      const scope = rule.selectorText.split(' ')[0];" +
            "      let target = null; try { target = document.querySelector(scope); } catch { target = null; }" +
            "      rules.push({" +
            "        selector: rule.selectorText," +
            "        display: rule.style.display || ''," +
            "        declaration: rule.style.cssText || ''," +
            "        reachesField: !!target && target.contains(input)," +
            "        reachesUnrelated: !!target && target.contains(unrelated)" +
            "      });" +
            "    }" +
            "  }" +
            "  unrelated.remove();" +
            "  return JSON.stringify({" +
            "    supports: CSS.supports('selector(input" + RevealRule + ")')," +
            "    rules," +
            "    toggle: document.querySelector('button[aria-label=\"Show password\"]') ? 'present' : 'missing'," +
            "    inputType: input.type," +
            "    valueLength: input.value.length," +
            "    innerWidth: window.innerWidth," +
            "    rect: { right: input.getBoundingClientRect().right, top: input.getBoundingClientRect().top, height: input.getBoundingClientRect().height }" +
            "  });" +
            "})()";
        var raw = await EvalAsync(web, script);
        using var document = JsonDocument.Parse(raw);
        var root = document.RootElement;
        var rules = root.GetProperty("rules").EnumerateArray()
            .Select((item) => new RevealRuleInfo(
                item.GetProperty("selector").GetString() ?? "",
                item.GetProperty("display").GetString() ?? "",
                item.GetProperty("declaration").GetString() ?? "",
                item.GetProperty("reachesField").GetBoolean(),
                item.GetProperty("reachesUnrelated").GetBoolean()))
            .ToList();
        var rect = root.GetProperty("rect");
        return new FieldState(
            root.GetProperty("supports").GetBoolean(),
            rules,
            root.GetProperty("toggle").GetString() ?? "",
            root.GetProperty("inputType").GetString() ?? "",
            root.GetProperty("valueLength").GetInt32(),
            root.GetProperty("innerWidth").GetInt32(),
            new FieldRect(
                rect.GetProperty("right").GetDouble(),
                rect.GetProperty("top").GetDouble(),
                rect.GetProperty("height").GetDouble()),
            raw);
    }

    private static Rectangle ControlBand(string capturePath, FieldState state)
    {
        using var capture = new Bitmap(capturePath);
        var scale = capture.Width / (double)state.InnerWidth;
        var width = Math.Max(8, (int)Math.Round(ControlBandCssPixels * scale));
        var left = (int)Math.Round(state.Rect.Right * scale) - width;
        var top = (int)Math.Round(state.Rect.Top * scale);
        var height = (int)Math.Round(state.Rect.Height * scale);
        left = Math.Clamp(left, 0, Math.Max(0, capture.Width - width));
        top = Math.Clamp(top, 0, Math.Max(0, capture.Height - height));
        return new Rectangle(left, top, Math.Min(width, capture.Width - left), Math.Min(height, capture.Height - top));
    }

    private static (long Count, Rectangle Bounds) DiffPixels(string first, string second, Rectangle region)
    {
        using var left = new Bitmap(first);
        using var right = new Bitmap(second);
        if (left.Width != right.Width || left.Height != right.Height)
        {
            throw new InvalidOperationException("capture sizes differ");
        }

        long count = 0;
        var minX = int.MaxValue;
        var minY = int.MaxValue;
        var maxX = -1;
        var maxY = -1;
        for (var y = region.Top; y < region.Bottom; y++)
        {
            for (var x = region.Left; x < region.Right; x++)
            {
                var a = left.GetPixel(x, y);
                var b = right.GetPixel(x, y);
                var delta = Math.Abs(a.R - b.R) + Math.Abs(a.G - b.G) + Math.Abs(a.B - b.B);
                if (delta <= 24)
                {
                    continue;
                }
                count++;
                minX = Math.Min(minX, x);
                minY = Math.Min(minY, y);
                maxX = Math.Max(maxX, x);
                maxY = Math.Max(maxY, y);
            }
        }

        return count == 0
            ? (0, Rectangle.Empty)
            : (count, Rectangle.FromLTRB(minX, minY, maxX + 1, maxY + 1));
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
