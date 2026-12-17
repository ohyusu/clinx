package routes;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;
import static java.nio.charset.StandardCharsets.UTF_8;

public final class Departures {
    private static String loaded(Class<?> type) throws Exception {
        var jar = Path.of(type.getProtectionDomain().getCodeSource().getLocation().toURI());
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(jar)));
    }
    public static void main(String[] args) throws Exception {
        String service = loaded(Departures.class), dependency = loaded(Schedule.class);
        var instance = UUID.randomUUID().toString();
        var http = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 8);
        http.createContext("/departures", ex -> {
            String district = null;
            int page = 1;
            String query = ex.getRequestURI().getRawQuery();
            if (query != null) for (String entry : query.split("&")) {
                if (entry.startsWith("district=")) district = entry.substring("district=".length());
                if (entry.startsWith("page=")) {
                    try { page = Integer.parseInt(entry.substring(5)); }
                    catch (NumberFormatException bad) { page = 0; }
                }
            }
            var list = Schedule.find(district);
            boolean valid = page > 0 && !"".equals(district);
            String stop = !valid || page > list.size() ? "" : list.get(page - 1).name();
            var json = valid ? "{\"total\":"+list.size()+",\"stop\":\""+stop+"\"}" : "{}";
            var response = json.getBytes(UTF_8);
            var headers = ex.getResponseHeaders();
            headers.add("Content-Type", "application/json");
            headers.add("X-Process", instance);
            headers.add("X-Service", service);
            headers.add("X-Schedule", dependency);
            ex.sendResponseHeaders(valid ? 200 : 400, response.length);
            try (var out = ex.getResponseBody()) { out.write(response); }
        });
        http.start();
        System.out.println(http.getAddress().getPort());
    }
}
