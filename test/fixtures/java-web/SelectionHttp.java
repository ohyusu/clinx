package example;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** A real Maven-built service used only in the original local delivery evaluation. */
public final class SelectionHttp {
    private record Row(String id, String title, String tenant, String region,
                       String tier, boolean active, int stock) {}
    private static final List<Row> ROWS = List.of(
            new Row("draft", "Prepare the draft", "tenant-a", "sg", "gold", true, 2),
            new Row("archive", "An archived item", "tenant-a", "sg", "gold", false, 5),
            new Row("silver", "Prepare the materials", "tenant-a", "sg", "silver", true, 3),
            new Row("empty", "Out of stock", "tenant-a", "sg", "gold", true, 0),
            new Row("foreign", "Another tenant", "tenant-b", "sg", "gold", true, 9),
            new Row("remote", "Another region", "tenant-a", "us", "gold", true, 9),
            new Row("review", "Review the change", "tenant-a", "sg", "gold", true, 1));

    private static final String INSTANCE = UUID.randomUUID().toString();
    private static String artifact;

    private static String sha256(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    private static String codeSource(Class<?> type) throws Exception {
        Path jar = Path.of(type.getProtectionDomain().getCodeSource().getLocation().toURI());
        if (!Files.isRegularFile(jar)) throw new IllegalStateException("Run the built JARs");
        return sha256(Files.readAllBytes(jar));
    }

    private static Map<String, String> query(String raw) {
        Map<String, String> values = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) return values;
        for (String pair : raw.split("&", -1)) {
            String[] parts = pair.split("=", 2);
            String key = URLDecoder.decode(parts[0], StandardCharsets.UTF_8);
            String value = parts.length == 2
                    ? URLDecoder.decode(parts[1], StandardCharsets.UTF_8) : "";
            if (values.putIfAbsent(key, value) != null) throw new IllegalArgumentException("duplicate");
        }
        return values;
    }

    private static int positive(Map<String, String> values, String key, int fallback, int limit) {
        if (!values.containsKey(key)) return fallback;
        String value = values.get(key);
        if (!value.matches("[1-9][0-9]*")) throw new IllegalArgumentException("number");
        int result = Integer.parseInt(value);
        if (result > limit) throw new IllegalArgumentException("limit");
        return result;
    }

    private static void reply(HttpExchange exchange, int status, String json) throws java.io.IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        exchange.getResponseHeaders().set("X-Candidate-Artifact", artifact);
        exchange.getResponseHeaders().set("X-Candidate-Instance", INSTANCE);
        exchange.sendResponseHeaders(status, bytes.length);
        try (var body = exchange.getResponseBody()) {
            body.write(bytes);
        }
    }

    private static void handle(HttpExchange exchange) throws java.io.IOException {
        try {
            if (!exchange.getRequestMethod().equals("GET") ||
                    !exchange.getRequestURI().getPath().equals("/api/items")) {
                reply(exchange, 404, "{\"error\":\"not found\"}");
                return;
            }
            Map<String, String> values = query(exchange.getRequestURI().getRawQuery());
            int page = positive(values, "page", 1, 100000);
            int size = positive(values, "size", 20, 50);
            // The server's tenant/region are fixed for this owned local fixture.
            // The separately owned policy supplies active/stock eligibility.
            List<Row> eligible = ROWS.stream()
                    .filter(row -> row.tenant().equals("tenant-a") && row.region().equals("sg"))
                    .filter(row -> Eligibility.eligible(row.active(), row.stock()))
                    .toList();
            // Baseline defect: the tier request is silently ignored.
            List<Row> selected = eligible;
            long start = (long) (page - 1) * size;
            List<Row> rows = selected.stream().skip(start).limit(size).toList();
            // These fixture strings are fixed constants, not interpolated user input.
            String items = rows.stream().map(row ->
                    "{\"id\":\"" + row.id() + "\",\"title\":\"" + row.title() +
                    "\",\"tier\":\"" + row.tier() + "\",\"archived\":false}")
                    .collect(java.util.stream.Collectors.joining(","));
            reply(exchange, 200, "{\"protocol\":1,\"items\":[" + items +
                    "],\"total\":" + selected.size() + "}");
        } catch (IllegalArgumentException error) {
            reply(exchange, 400, "{\"error\":\"invalid request\"}");
        } finally {
            exchange.close();
        }
    }

    public static void main(String[] args) throws Exception {
        // Measure the JARs containing the actual loaded classes, not a declared version.
        String files = "{\"service/application.jar\":\"" + codeSource(SelectionHttp.class) +
                "\",\"service/policy.jar\":\"" + codeSource(Eligibility.class) + "\"}";
        artifact = sha256(files.getBytes(StandardCharsets.UTF_8));
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/items", SelectionHttp::handle);
        server.start();
        Runtime.getRuntime().addShutdownHook(new Thread(() -> server.stop(0)));
        System.out.println("{\"type\":\"listening\",\"port\":" + server.getAddress().getPort() +
                ",\"instance\":\"" + INSTANCE + "\",\"artifact\":\"" + artifact +
                "\",\"loadedFiles\":" + files + "}");
    }
}
