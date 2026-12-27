package rewards.notes;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;
import rewards.model.HistoryKey;
import rewards.support.Json;

/** Turns the key to go on from into text for the caller, and back. */
public class PageToken {
    private final Json json;

    public PageToken(Json json) {
        this.json = json;
    }

    public String encodeKey(HistoryKey key) {
        if (key == null) {
            return null;
        }
        String raw = json.write(Map.of("userId", key.userId(), "awardId", key.awardId()));
        return Base64.getUrlEncoder().encodeToString(raw.getBytes(StandardCharsets.UTF_8));
    }

    public HistoryKey decodeKey(String token) {
        if (token == null || token.isEmpty()) {
            return null;
        }
        Map<String, Object> key = json.read(new String(Base64.getUrlDecoder().decode(token), StandardCharsets.UTF_8));
        if (key.isEmpty()) {
            throw new IllegalArgumentException("Invalid pagination token");
        }
        return new HistoryKey((String) key.get("userId"), (String) key.get("awardId"));
    }
}
