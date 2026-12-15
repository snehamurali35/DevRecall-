package com.example.demoservice;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
public class DemoController {

    private final RateLimiter rateLimiter;

    public DemoController(RateLimiter rateLimiter) {
        this.rateLimiter = rateLimiter;
    }

    @GetMapping("/api/demo")
    public ResponseEntity<String> demo(
            @RequestParam String userId) {

        if (!rateLimiter.allowRequest(userId)) {
            return ResponseEntity.status(429)
                    .body("Rate limit exceeded");
        }

        return ResponseEntity.ok("Request successful");
    }
}