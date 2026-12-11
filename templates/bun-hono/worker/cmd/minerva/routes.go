package main

import "github.com/norman404/minerva"

var routes = []minerva.Route{
	{Pattern: "/api/hello", To: minerva.Worker},
}
