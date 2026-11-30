import UIKit
import WebKit

@main
final class SiteLingoApp: UIResponder, UIApplicationDelegate {}

final class MeetingSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = MeetingViewController()
        self.window = window
        window.makeKeyAndVisible()
    }
}

final class MeetingViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var server: URL?
    private var portal: WKWebView!

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        portal = WKWebView(frame: .zero, configuration: config)
        portal.uiDelegate = self
        portal.navigationDelegate = self
        portal.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(portal)
        NSLayoutConstraint.activate([
            portal.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            portal.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            portal.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            portal.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        if let value = Bundle.main.object(forInfoDictionaryKey: "SiteLingoServer") as? String,
           let url = URL(string: value), url.scheme == "https", url.host != nil,
           url.user == nil, url.password == nil {
            server = url
            portal.load(URLRequest(url: url))
        }
    }

    private func trusted(_ url: URL?) -> Bool {
        guard let url, let server else { return false }
        return url.scheme == "https" && url.host == server.host && (url.port ?? 443) == (server.port ?? 443)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(trusted(action.request.url) ? .allow : .cancel)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        decisionHandler(trusted(response.response.url) ? .allow : .cancel)
    }

    func webView(
        _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        let expectedPort = server?.port ?? 443
        let originPort = origin.port == 0 ? 443 : origin.port
        let allowed = frame.isMainFrame && trusted(webView.url) && origin.protocol == "https"
            && origin.host == server?.host && originPort == expectedPort
        decisionHandler(allowed && type == .microphone ? .prompt : .deny)
    }
}
