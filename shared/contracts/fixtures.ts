/**
 * One tiny OpenAPI spec and a response that violates it, shared by the shared,
 * app-runner and CLI contract tests so all three assert the same violation
 * paths. Test support only; nothing in a shipped bundle imports this.
 */
export const CONTRACT_FIXTURE_SPEC = `openapi: 3.0.3
info:
  title: Users
  version: '1'
paths:
  /users/{id}:
    get:
      operationId: getUser
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        '200':
          description: The user
          headers:
            X-Request-Id:
              required: true
              schema: { type: string }
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
components:
  schemas:
    User:
      type: object
      required: [id, name]
      properties:
        id: { type: integer }
        name: { type: string }
        role: { type: string, enum: [admin, user] }
`;

/** Request path the fixture's operation matches. */
export const CONTRACT_FIXTURE_PATH = '/users/42';

export const CONTRACT_FIXTURE_CONFORMING = {
  status: 200,
  headers: { 'content-type': 'application/json', 'x-request-id': 'abc' } as Record<string, string>,
  body: JSON.stringify({ id: 42, name: 'Ada', role: 'admin' }),
};

/** `id` has the wrong type, `name` is missing, `role` is not in the enum, and a required header is absent. */
export const CONTRACT_FIXTURE_VIOLATING = {
  status: 200,
  headers: { 'content-type': 'application/json' } as Record<string, string>,
  body: JSON.stringify({ id: '42', role: 'root' }),
};

/** Sorted violation paths every host must report for {@link CONTRACT_FIXTURE_VIOLATING}. */
export const CONTRACT_FIXTURE_VIOLATION_PATHS = ['/headers/X-Request-Id', '/id', '/name', '/role'];
