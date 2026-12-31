#ifndef SINCPRO_MOBILE_RUNTIME_H
#define SINCPRO_MOBILE_RUNTIME_H
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* One interpreter on one dedicated host worker. Paths belong to the signed bundle. */
typedef enum {
    SP_OK,
    SP_CONFIGURATION,
    SP_STARTUP,
    SP_DISPATCH,
    SP_WRONG_WORKER
} SPStatus;

SPStatus sp_start(const char *const paths[], size_t count, const char *database);
SPStatus sp_dispatch(const char *body, const char *key, char **reply);
void sp_free(char *reply);

#ifdef __cplusplus
}
#endif
#endif
