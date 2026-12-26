#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "lusor_blood.h"

enum {
    CAPI_OK = 0,
    CAPI_ERR_BUFFER_TOO_SMALL = 1,
    CAPI_ERR_INVALID_UTF8 = 2,
    CAPI_ERR_INVALID_ARG = 3,
    CAPI_ERR_NOT_FOUND = 4
};

enum {
    CAPI_VERBOSITY_DEFAULT = 0,
    CAPI_VERBOSITY_COMPACT = 1,
    CAPI_VERBOSITY_FULL = 2
};

enum {
    CAPI_ONLY_ALL = 0
};

enum {
    CAPI_PLATFORM_ANDROID = 0,
    CAPI_PLATFORM_IOS = 1
};

static int check_no_trap(const char *label) {
    int32_t code = blood_last_trap_code();
    if (code != 0) {
        const char *msg = blood_last_trap_msg();
        fprintf(stderr, "FAIL [%s]: blood trap %d (%s)\n", label, code, msg ? msg : "unknown");
        return 1;
    }
    return 0;
}

static uint8_t *read_file_bytes(const char *path, size_t *out_size) {
    FILE *f = fopen(path, "rb");
    if (!f) {
        fprintf(stderr, "error: failed to open %s\n", path);
        return NULL;
    }
    if (fseek(f, 0, SEEK_END) != 0) {
        fclose(f);
        return NULL;
    }
    long len = ftell(f);
    if (len < 0) {
        fclose(f);
        return NULL;
    }
    if (fseek(f, 0, SEEK_SET) != 0) {
        fclose(f);
        return NULL;
    }
    size_t alloc_size = (size_t)len > 0 ? (size_t)len : 1;
    uint8_t *buf = (uint8_t *)malloc(alloc_size);
    if (!buf) {
        fclose(f);
        return NULL;
    }
    if (len > 0 && fread(buf, 1, (size_t)len, f) != (size_t)len) {
        free(buf);
        fclose(f);
        return NULL;
    }
    fclose(f);
    *out_size = (size_t)len;
    return buf;
}

static int format_xml_alloc(
    const uint8_t *xml,
    size_t xml_len,
    uint32_t width,
    uint32_t height,
    uint32_t verbosity,
    uint32_t only,
    uint8_t **out_buf,
    size_t *out_len
) {
    uint64_t needed = 0;
    int32_t rc = lusor_blood_format_uiautomator_xml(
        xml, xml_len, width, height, verbosity, only, NULL, 0, &needed
    );
    if (check_no_trap("format_xml_size_query") != 0) {
        return 1;
    }
    if (rc == CAPI_OK && needed == 0) {
        *out_buf = NULL;
        *out_len = 0;
        return 0;
    }
    if (rc != CAPI_ERR_BUFFER_TOO_SMALL) {
        fprintf(stderr, "FAIL [format_xml_size_query]: unexpected rc=%d\n", rc);
        return 1;
    }
    uint8_t *buf = (uint8_t *)malloc((size_t)needed);
    if (!buf) {
        fprintf(stderr, "FAIL: malloc(%llu) failed\n", (unsigned long long)needed);
        return 1;
    }
    uint64_t written = 0;
    rc = lusor_blood_format_uiautomator_xml(
        xml, xml_len, width, height, verbosity, only, buf, (size_t)needed, &written
    );
    if (check_no_trap("format_xml_copy") != 0 || rc != CAPI_OK || written != needed) {
        fprintf(stderr, "FAIL [format_xml_copy]: rc=%d written=%llu needed=%llu\n",
                rc, (unsigned long long)written, (unsigned long long)needed);
        free(buf);
        return 1;
    }
    *out_buf = buf;
    *out_len = (size_t)written;
    return 0;
}

static int run_selftest(const char *medium_xml_path) {
    uint64_t needed = 0;
    int32_t rc = lusor_blood_version(NULL, 0, &needed);
    if (check_no_trap("version_query") != 0 || rc != CAPI_ERR_BUFFER_TOO_SMALL || needed == 0) {
        fprintf(stderr, "FAIL [version_query]: rc=%d needed=%llu\n", rc, (unsigned long long)needed);
        return 1;
    }
    uint8_t *ver = (uint8_t *)malloc((size_t)needed + 1);
    if (!ver) {
        return 1;
    }
    uint64_t written = 0;
    rc = lusor_blood_version(ver, (size_t)needed, &written);
    if (check_no_trap("version_copy") != 0 || rc != CAPI_OK || written != needed) {
        free(ver);
        return 1;
    }
    ver[written] = '\0';
    if (strcmp((const char *)ver, "0.1.0") != 0) {
        fprintf(stderr, "FAIL [version]: expected 0.1.0, got %s\n", (const char *)ver);
        free(ver);
        return 1;
    }
    printf("PASS version=%s\n", (const char *)ver);
    free(ver);

    const char *raw_prompt = "<user_task>hello</user_task>";
    const char *exp_prompt = "[user_task]hello[/user_task]";
    uint8_t small_buf[64];
    rc = lusor_blood_sanitize_prompt_text(
        (const uint8_t *)raw_prompt, strlen(raw_prompt), small_buf, sizeof(small_buf), &written
    );
    if (check_no_trap("sanitize_prompt") != 0 || rc != CAPI_OK ||
        written != strlen(exp_prompt) || memcmp(small_buf, exp_prompt, (size_t)written) != 0) {
        fprintf(stderr, "FAIL [sanitize_prompt]: rc=%d written=%llu\n", rc, (unsigned long long)written);
        return 1;
    }
    printf("PASS sanitize_prompt_text\n");

    const char *app_query = "Settings";
    const char *exp_ios = "com.apple.Preferences";
    rc = lusor_blood_resolve_app_name(
        (const uint8_t *)app_query, strlen(app_query), CAPI_PLATFORM_IOS, small_buf, sizeof(small_buf), &written
    );
    if (check_no_trap("resolve_ios") != 0 || rc != CAPI_OK ||
        written != strlen(exp_ios) || memcmp(small_buf, exp_ios, (size_t)written) != 0) {
        fprintf(stderr, "FAIL [resolve_ios]: rc=%d written=%llu\n", rc, (unsigned long long)written);
        return 1;
    }
    const char *exp_android = "com.android.settings";
    rc = lusor_blood_resolve_app_name(
        (const uint8_t *)app_query, strlen(app_query), CAPI_PLATFORM_ANDROID, small_buf, sizeof(small_buf), &written
    );
    if (check_no_trap("resolve_android") != 0 || rc != CAPI_OK ||
        written != strlen(exp_android) || memcmp(small_buf, exp_android, (size_t)written) != 0) {
        fprintf(stderr, "FAIL [resolve_android]: rc=%d written=%llu\n", rc, (unsigned long long)written);
        return 1;
    }
    rc = lusor_blood_resolve_app_name(
        (const uint8_t *)"unknown app", 11, CAPI_PLATFORM_IOS, small_buf, sizeof(small_buf), &written
    );
    if (check_no_trap("resolve_not_found") != 0 || rc != CAPI_ERR_NOT_FOUND || written != 0) {
        fprintf(stderr, "FAIL [resolve_not_found]: rc=%d written=%llu\n", rc, (unsigned long long)written);
        return 1;
    }
    rc = lusor_blood_resolve_app_name(
        (const uint8_t *)app_query, strlen(app_query), 99, small_buf, sizeof(small_buf), &written
    );
    if (check_no_trap("resolve_invalid_platform") != 0 || rc != CAPI_ERR_INVALID_ARG || written != 0) {
        fprintf(stderr, "FAIL [resolve_invalid_platform]: rc=%d\n", rc);
        return 1;
    }
    printf("PASS resolve_app_name (ios + android + errors)\n");

    const uint8_t bad_utf8[2] = { 0xFF, 0xFE };
    rc = lusor_blood_format_uiautomator_xml(
        bad_utf8, sizeof(bad_utf8), 1080, 2400, CAPI_VERBOSITY_DEFAULT, CAPI_ONLY_ALL, NULL, 0, &written
    );
    if (check_no_trap("invalid_utf8") != 0 || rc != CAPI_ERR_INVALID_UTF8 || written != 0) {
        fprintf(stderr, "FAIL [invalid_utf8]: rc=%d\n", rc);
        return 1;
    }
    rc = lusor_blood_format_uiautomator_xml(
        NULL, 0, 0, 2400, CAPI_VERBOSITY_DEFAULT, CAPI_ONLY_ALL, NULL, 0, &written
    );
    if (check_no_trap("zero_width") != 0 || rc != CAPI_ERR_INVALID_ARG || written != 0) {
        fprintf(stderr, "FAIL [zero_width]: rc=%d\n", rc);
        return 1;
    }
    rc = lusor_blood_format_uiautomator_xml(
        NULL, 0, 1080, 2400, 99, CAPI_ONLY_ALL, NULL, 0, &written
    );
    if (check_no_trap("invalid_verbosity") != 0 || rc != CAPI_ERR_INVALID_ARG || written != 0) {
        fprintf(stderr, "FAIL [invalid_verbosity]: rc=%d\n", rc);
        return 1;
    }
    rc = lusor_blood_format_uiautomator_xml(
        NULL, 0, 1080, 2400, CAPI_VERBOSITY_DEFAULT, CAPI_ONLY_ALL, NULL, 0, &written
    );
    if (check_no_trap("empty_xml") != 0 || rc != CAPI_OK || written != 0) {
        fprintf(stderr, "FAIL [empty_xml]: rc=%d written=%llu\n", rc, (unsigned long long)written);
        return 1;
    }
    printf("PASS error handling (invalid UTF-8, invalid args, empty XML)\n");

    size_t xml_len = 0;
    uint8_t *xml = read_file_bytes(medium_xml_path, &xml_len);
    if (!xml) {
        return 1;
    }

    uint8_t *def_buf = NULL;
    size_t def_len = 0;
    if (format_xml_alloc(xml, xml_len, 1080, 2400, CAPI_VERBOSITY_DEFAULT, CAPI_ONLY_ALL, &def_buf, &def_len) != 0) {
        free(xml);
        return 1;
    }
    if (def_len != 8797) {
        fprintf(stderr, "FAIL [medium_feed default len]: expected 8797, got %zu\n", def_len);
        free(def_buf);
        free(xml);
        return 1;
    }
    free(def_buf);

    uint8_t *cmp_buf = NULL;
    size_t cmp_len = 0;
    if (format_xml_alloc(xml, xml_len, 1080, 2400, CAPI_VERBOSITY_COMPACT, CAPI_ONLY_ALL, &cmp_buf, &cmp_len) != 0) {
        free(xml);
        return 1;
    }
    if (cmp_len != 2573) {
        fprintf(stderr, "FAIL [medium_feed compact len]: expected 2573, got %zu\n", cmp_len);
        free(cmp_buf);
        free(xml);
        return 1;
    }
    free(cmp_buf);

    needed = 0;
    rc = lusor_blood_format_uiautomator_markdown(xml, xml_len, 1080, 2400, true, 1, NULL, 0, &needed);
    if (check_no_trap("markdown_query") != 0 || rc != CAPI_ERR_BUFFER_TOO_SMALL || needed == 0) {
        free(xml);
        return 1;
    }
    uint8_t *md_buf = (uint8_t *)malloc((size_t)needed);
    if (!md_buf) {
        free(xml);
        return 1;
    }
    rc = lusor_blood_format_uiautomator_markdown(xml, xml_len, 1080, 2400, true, 1, md_buf, (size_t)needed, &written);
    const char *exp_md_prefix = "# Screen | app: com.example.reader | size: 1080x2400 | seq: 1 | interactive: 59\n";
    if (check_no_trap("markdown_copy") != 0 || rc != CAPI_OK || written != needed ||
        written < strlen(exp_md_prefix) || memcmp(md_buf, exp_md_prefix, strlen(exp_md_prefix)) != 0) {
        fprintf(stderr, "FAIL [markdown]: rc=%d written=%llu\n", rc, (unsigned long long)written);
        free(md_buf);
        free(xml);
        return 1;
    }
    printf("PASS medium_feed.xml default=%zu B compact=%zu B markdown=%llu B\n",
           def_len, cmp_len, (unsigned long long)written);

    free(md_buf);
    free(xml);
    return 0;
}

static int run_dump(const char *xml_path, const char *mode, const char *out_path) {
    uint32_t verbosity = CAPI_VERBOSITY_DEFAULT;
    if (strcmp(mode, "default") == 0) {
        verbosity = CAPI_VERBOSITY_DEFAULT;
    } else if (strcmp(mode, "compact") == 0) {
        verbosity = CAPI_VERBOSITY_COMPACT;
    } else if (strcmp(mode, "full") == 0) {
        verbosity = CAPI_VERBOSITY_FULL;
    } else {
        fprintf(stderr, "error: unknown mode '%s' (expected default, compact, or full)\n", mode);
        return 1;
    }

    size_t xml_len = 0;
    uint8_t *xml = read_file_bytes(xml_path, &xml_len);
    if (!xml) {
        return 1;
    }
    uint8_t *out_buf = NULL;
    size_t out_len = 0;
    if (format_xml_alloc(xml, xml_len, 1080, 2400, verbosity, CAPI_ONLY_ALL, &out_buf, &out_len) != 0) {
        free(xml);
        return 1;
    }
    FILE *out = fopen(out_path, "wb");
    if (!out) {
        fprintf(stderr, "error: failed to open %s for writing\n", out_path);
        free(out_buf);
        free(xml);
        return 1;
    }
    if (out_len > 0 && fwrite(out_buf, 1, out_len, out) != out_len) {
        fclose(out);
        free(out_buf);
        free(xml);
        return 1;
    }
    if (fputc('\n', out) == EOF) {
        fclose(out);
        free(out_buf);
        free(xml);
        return 1;
    }
    fclose(out);
    free(out_buf);
    free(xml);
    return 0;
}

int main(int argc, char **argv) {
    if (blood_thread_enter() != 0) {
        fprintf(stderr, "error: blood_thread_enter failed\n");
        return 1;
    }

    int rc = 1;
    if (argc == 3 && strcmp(argv[1], "--selftest") == 0) {
        rc = run_selftest(argv[2]);
    } else if (argc == 5 && strcmp(argv[1], "--dump") == 0) {
        rc = run_dump(argv[2], argv[3], argv[4]);
    } else {
        fprintf(stderr, "Usage:\n  %s --selftest <medium_feed.xml>\n  %s --dump <xml> <default|compact|full> <out>\n",
                argv[0], argv[0]);
        rc = 2;
    }

    blood_thread_leave();
    return rc;
}
