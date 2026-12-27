package rewards.support;

import java.util.Map;

public interface Json {
    /** Throws IllegalArgumentException when the text is not a JSON object. */
    Map<String, Object> read(String text);

    String write(Object value);
}
