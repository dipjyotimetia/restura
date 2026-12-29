import { expect, it } from 'vitest';
import { httpFileToCollection } from './convert';
import { parseHttpFile } from './parse';

/** Files in the style that each tool documents, in our own words. */
const read = (source: string) => {
  const doc = parseHttpFile(source);
  return { doc, ...httpFileToCollection(doc, { name: 'x' }) };
};

it('reads a file for the REST Client', () => {
  const { doc, plans } = read(`@hostname = api.test
@port = 8080
@host = {{hostname}}:{{port}}

### Log in
# @name login
POST https://{{host}}/login HTTP/1.1
Content-Type: application/x-www-form-urlencoded

name=a
&password=b

### Then use the token
# @no-redirect
GET https://{{host}}/comments
    ?page=2
    &pageSize=10
Authorization: Bearer {{login.response.body.$.token}}`);
  expect(doc.requests.map(({ name, url }) => [name, url])).toEqual([
    ['login', 'https://{{host}}/login'],
    ['Then use the token', 'https://{{host}}/comments?page=2&pageSize=10'],
  ]);
  expect(plans.map(({ issues }) => issues)).toEqual([[], []]);
  expect(plans[1]?.needs[0]?.source.name).toBe('login');
});

it('reads a file for JetBrains', () => {
  const { collection, plans } = read(`### Create
< {%
  request.variables.set("x", "1")
%}
POST https://a.test/items
Content-Type: application/json

{ "id": {{x}} }

> {%
  client.test("Status", () => client.assert(response.status === 201));
%}

>> ./out.json

### Upload
POST https://a.test/upload
Content-Type: multipart/form-data; boundary=b

--b
Content-Disposition: form-data; name="note"

hello
--b--`);
  expect(plans.map((plan) => plan.issues.map(({ kind }) => kind).sort())).toEqual([
    ['pre-request-script', 'response-handler', 'response-link'],
    [],
  ]);
  expect(collection.items[1]?.request).toMatchObject({
    body: { type: 'form-data', formData: [{ key: 'note', value: 'hello' }] },
  });
});

it('reads a file for Visual Studio', () => {
  const { doc, plans } = read(`@App_HostAddress = http://a.test

GET {{App_HostAddress}}/weather/
Accept: application/json

###

# @name create
POST {{App_HostAddress}}/items
Content-Type: application/json

{ "at": "{{$datetime iso8601}}", "user": "{{$processEnv USERNAME}}" }`);
  expect(doc.requests.map(({ method }) => method)).toEqual(['GET', 'POST']);
  expect(plans.flatMap(({ issues }) => issues)).toEqual([]);
  expect(plans[1]?.environment).toEqual([{ source: 'process', name: 'USERNAME' }]);
});
