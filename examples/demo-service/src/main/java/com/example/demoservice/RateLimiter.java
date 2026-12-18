package com.example.demoservice;

import org.springframework.stereotype.Service;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

@Service
public class RateLimiter {

    private final Map<String, Integer> buckets =
            new ConcurrentHashMap<>();

    public boolean allowRequest(String userId) {
        int count = buckets.merge(userId, 5, Integer::sum);
        return count <= 10;
    }
}