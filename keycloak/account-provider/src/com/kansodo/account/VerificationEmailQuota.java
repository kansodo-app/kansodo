package com.kansodo.account;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;

@Entity
@Table(name = "KANSODO_VERIFICATION_EMAIL")
public class VerificationEmailQuota {

    @Id
    @Column(name = "USER_ID", length = 36)
    private String userId;

    @Column(name = "SENT_AT", nullable = false, length = 255)
    private String sentAt = "";

    public VerificationEmailQuota() {}

    public VerificationEmailQuota(String userId) {
        this.userId = userId;
    }

    public List<Long> history() {
        return sentAt.isEmpty()
            ? List.of()
            : Arrays.stream(sentAt.split(",")).map(Long::parseLong).toList();
    }

    public void record(List<Long> history) {
        sentAt = history.stream().map(String::valueOf).collect(Collectors.joining(","));
    }
}
