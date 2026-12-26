#!/usr/bin/env python3
"""Exercise the preview settings rail through a running W3C WebDriver.

Example: python3 docs/prototypes/webkit-settings-rail-probe.py \
  --driver http://127.0.0.1:9515 --app http://127.0.0.1:1420

Requires a separately provisioned MiniBrowser/WebKitWebDriver and desktop
preview. This is a browser-preview probe, not a packaged-app or AT test. It
changes the preview's local theme setting and uses CSS zoom, not OS scaling.
"""

import argparse
import json
import time
import urllib.error
import urllib.request


def request(url, method="GET", body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        url, data=data, method=method, headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as response:
            return json.load(response)["value"]
    except urllib.error.HTTPError as error:
        raise RuntimeError(error.read().decode()) from error


class Driver:
    def __init__(self, url):
        self.url = url.rstrip("/")
        result = request(
            self.url + "/session",
            "POST",
            {"capabilities": {"alwaysMatch": {"browserName": "MiniBrowser"}}},
        )
        self.session = self.url + "/session/" + result["sessionId"]
        print(json.dumps({"capabilities": result["capabilities"]}), flush=True)

    def command(self, path, method="GET", body=None):
        return request(self.session + path, method, body)

    def js(self, script, *args):
        return self.command("/execute/sync", "POST", {"script": script, "args": args})

    def navigate(self, url):
        self.command("/url", "POST", {"url": url})
        time.sleep(2)

    def actions(self, actions):
        # WebKitWebDriver can retain wheel-source state across action sequences.
        self.command("/actions", "DELETE")
        self.command("/actions", "POST", {"actions": actions})

    def enter(self):
        self.actions(
            [{"type": "key", "id": "keyboard", "actions": [
                {"type": "keyDown", "value": "\ue007"},
                {"type": "keyUp", "value": "\ue007"},
            ]}]
        )


def prepare(driver, app, theme, zoom):
    driver.navigate(app + "/dashboard/settings/dictation?previewPopup=hidden")
    driver.js('localStorage.setItem("mui-mode", arguments[0]); location.reload()', theme)
    time.sleep(3)
    driver.js("document.documentElement.style.zoom=arguments[0]", str(zoom))
    time.sleep(0.4)
    state = driver.js("""return {
      theme: document.documentElement.getAttribute('data-mui-color-scheme'),
      zoom: getComputedStyle(document.documentElement).zoom,
      supports: CSS.supports('height', '100cqh'),
      pane: document.querySelector('[data-collapsing-header-scroller]')
        ?.getBoundingClientRect().height,
    }""")
    assert state["theme"] == theme and float(state["zoom"]) == zoom, state
    assert state["supports"] and state["pane"] > 100, state


def keyboard_routes(driver):
    links = driver.js("""return [...document.querySelectorAll('.settings-layout-frame a')]
      .map(e => ({name:e.textContent.trim(), href:e.getAttribute('href')}))""")
    assert len(links) == 8, links
    for link in links:
        driver.js("""[...document.querySelectorAll('.settings-layout-frame a')]
          .find(e => e.getAttribute('href') === arguments[0]).focus()""", link["href"])
        time.sleep(0.35)
        position = driver.js("""let a=document.activeElement,r=a.getBoundingClientRect(),
          f=document.querySelector('.settings-layout-frame').getBoundingClientRect();
          return {name:a.textContent.trim(),top:r.top,bottom:r.bottom,ftop:f.top,
            fbottom:f.bottom,viewport:innerHeight/parseFloat(getComputedStyle(document.documentElement).zoom)}""")
        assert position["name"] == link["name"], position
        assert position["bottom"] > max(0, position["ftop"]), position
        assert position["top"] < min(position["viewport"], position["fbottom"]), position
        driver.enter()
        time.sleep(0.8)
        current = driver.js("""return {path:location.pathname,
          selected:document.querySelector('.settings-layout-frame a[aria-current=page]')?.getAttribute('href'),
          scroller:!!document.querySelector('[data-collapsing-header-scroller]')}""")
        assert current["path"] == link["href"] == current["selected"] and current["scroller"], current
    return len(links)


def wheel_chain(driver):
    driver.js("""let f=document.querySelector('.settings-layout-frame'),
      s=document.querySelector('[data-collapsing-header-scroller]');
      s.scrollTop=0; f.scrollTop=f.scrollHeight""")
    time.sleep(0.5)
    state = """return {outer:document.querySelector('.settings-layout-frame').scrollTop,
      inner:document.querySelector('[data-collapsing-header-scroller]').scrollTop}"""
    before = driver.js(state)
    assert before["outer"] > 50 and before["inner"] == 0, before
    driver.actions([{"type": "wheel", "id": "wheel", "actions": [
        {"type": "scroll", "origin": "viewport", "x": 200, "y": 300,
         "deltaX": 0, "deltaY": -400, "duration": 100}
    ]}])
    time.sleep(0.8)
    after = driver.js(state)
    assert after["outer"] < before["outer"] and after["inner"] == 0, (before, after)
    return {"before": before, "after": after}


def search(driver, app):
    driver.navigate(app + "/dashboard/settings/account?previewPopup=hidden")
    driver.js("""document.documentElement.style.zoom=2;
      document.querySelector('.settings-layout-frame input').focus()""")
    actions = []
    for char in "microphone":
        actions.extend([{"type": "keyDown", "value": char}, {"type": "keyUp", "value": char}])
    driver.actions([{"type": "key", "id": "keyboard", "actions": actions}])
    time.sleep(1)
    found = driver.js("""let e=[...document.querySelectorAll('button')]
      .find(x=>x.innerText.trim().startsWith('Microphone'));
      if (!e) return false; e.focus(); return true""")
    assert found, "microphone search result not found"
    time.sleep(0.5)
    result = driver.js("""let r=document.activeElement.getBoundingClientRect();
      return {top:r.top,bottom:r.bottom,viewport:innerHeight/2,
        label:document.activeElement.innerText}""")
    assert result["label"].startswith("Microphone"), result
    assert result["bottom"] > 0 and result["top"] < result["viewport"], result
    driver.enter()
    time.sleep(2)
    result = driver.js("return {path:location.pathname, focus:document.activeElement?.id}")
    assert result == {"path": "/dashboard/settings/dictation", "focus": "setting-microphone"}, result
    driver.enter()
    time.sleep(0.7)
    dialog = driver.js("""let e=document.querySelector('[role=dialog]');
      return e ? {text:e.innerText.slice(0,100), focused:e.contains(document.activeElement)} : null""")
    assert dialog and "Microphone settings" in dialog["text"] and dialog["focused"], dialog
    return {"navigation": result, "dialog": dialog}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--driver", required=True)
    parser.add_argument("--app", required=True)
    args = parser.parse_args()
    app = args.app.rstrip("/")
    driver = Driver(args.driver)
    try:
        rect = driver.command("/window/rect", "POST", {"width": 360, "height": 480, "x": 0, "y": 0})
        print(json.dumps({"window": rect}), flush=True)
        for theme in ("light", "dark"):
            for zoom in (1, 2):
                prepare(driver, app, theme, zoom)
                print(json.dumps({"theme": theme, "zoom": zoom, "keyboard_routes": keyboard_routes(driver)}), flush=True)
            prepare(driver, app, theme, 2)
            print(json.dumps({"theme": theme, "zoom": 2, "wheel": wheel_chain(driver)}), flush=True)
        print(json.dumps({"search": search(driver, app)}), flush=True)
    finally:
        driver.command("", "DELETE")


if __name__ == "__main__":
    main()
