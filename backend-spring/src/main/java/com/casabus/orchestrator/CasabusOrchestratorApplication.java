package com.casabus.orchestrator;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.data.mongodb.repository.config.EnableMongoRepositories;

@SpringBootApplication
@EnableJpaRepositories(basePackages = "com.casabus.orchestrator.repository.jpa")
@EnableMongoRepositories(basePackages = "com.casabus.orchestrator.repository.mongo")
public class CasabusOrchestratorApplication {

    public static void main(String[] args) {
        SpringApplication.run(CasabusOrchestratorApplication.class, args);
    }
}
